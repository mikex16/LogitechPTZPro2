/**
 * Pure-JS Offline QR Code Generator (ISO/IEC 18004)
 * Supports Byte Mode (UTF-8), Versions 1-10, Error Correction Levels L and M.
 * Zero external dependencies — renders crisp scalable SVG with quiet zone.
 */
(function (global) {
    'use strict';

    // GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
    var GF_EXP = new Uint8Array(512);
    var GF_LOG = new Uint8Array(256);
    (function initGF() {
        var x = 1;
        for (var i = 0; i < 255; i++) {
            GF_EXP[i] = x;
            GF_LOG[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11d;
        }
        for (var j = 255; j < 512; j++) {
            GF_EXP[j] = GF_EXP[j - 255];
        }
    })();

    function gfMul(a, b) {
        if (a === 0 || b === 0) return 0;
        return GF_EXP[GF_LOG[a] + GF_LOG[b]];
    }

    function rsGeneratorPoly(degree) {
        var poly = [1];
        for (var i = 0; i < degree; i++) {
            var next = new Array(poly.length + 1).fill(0);
            var factor = GF_EXP[i];
            for (var j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], factor);
            }
            poly = next;
        }
        return poly;
    }

    function rsComputeRemainder(data, ecCount) {
        var gen = rsGeneratorPoly(ecCount);
        var rem = new Uint8Array(ecCount);
        for (var i = 0; i < data.length; i++) {
            var factor = data[i] ^ rem[0];
            for (var j = 0; j < ecCount - 1; j++) {
                rem[j] = rem[j + 1];
            }
            rem[ecCount - 1] = 0;
            if (factor !== 0) {
                for (var k = 0; k < ecCount; k++) {
                    rem[k] ^= gfMul(gen[k + 1], factor);
                }
            }
        }
        return rem;
    }

    // Alignment pattern coordinates per version (1..10)
    var ALIGN_COORDS = {
        1: [],
        2: [6, 18],
        3: [6, 22],
        4: [6, 26],
        5: [6, 30],
        6: [6, 34],
        7: [6, 22, 38],
        8: [6, 24, 42],
        9: [6, 26, 46],
        10: [6, 28, 50]
    };

    // Block specs: [ecPerBlock, g1Count, g1Data, g2Count, g2Data]
    var EC_TABLES = {
        L: {
            bits: 1, // 01
            versions: {
                1: [7, 1, 19, 0, 0],
                2: [10, 1, 34, 0, 0],
                3: [15, 1, 55, 0, 0],
                4: [20, 1, 80, 0, 0],
                5: [26, 1, 108, 0, 0],
                6: [18, 2, 68, 0, 0],
                7: [20, 2, 78, 0, 0],
                8: [24, 2, 97, 0, 0],
                9: [30, 2, 116, 0, 0],
                10: [18, 2, 68, 2, 69]
            }
        },
        M: {
            bits: 0, // 00
            versions: {
                1: [10, 1, 16, 0, 0],
                2: [16, 1, 28, 0, 0],
                3: [26, 1, 44, 0, 0],
                4: [18, 2, 32, 0, 0],
                5: [24, 2, 43, 0, 0],
                6: [16, 4, 27, 0, 0],
                7: [18, 4, 31, 0, 0],
                8: [22, 2, 38, 2, 39],
                9: [22, 3, 36, 2, 37],
                10: [26, 4, 43, 1, 44]
            }
        }
    };

    function utf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') {
            return Array.from(new TextEncoder().encode(str));
        }
        var out = [];
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if (c < 0x80) {
                out.push(c);
            } else if (c < 0x800) {
                out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
                var c2 = str.charCodeAt(++i);
                var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
                out.push(
                    0xf0 | (cp >> 18),
                    0x80 | ((cp >> 12) & 0x3f),
                    0x80 | ((cp >> 6) & 0x3f),
                    0x80 | (cp & 0x3f)
                );
            } else {
                out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            }
        }
        return out;
    }

    function totalDataCodewords(spec) {
        return spec[1] * spec[2] + spec[3] * spec[4];
    }

    function selectVersion(byteLen, ecLevel) {
        var table = EC_TABLES[ecLevel] || EC_TABLES.M;
        for (var v = 1; v <= 10; v++) {
            var dataBytes = totalDataCodewords(table.versions[v]);
            var charCountBits = v >= 10 ? 16 : 8;
            var neededBits = 4 + charCountBits + byteLen * 8;
            if (neededBits <= dataBytes * 8) {
                return { version: v, level: ecLevel, table: table };
            }
        }
        // Fallback to Level L if M is too tight
        if (ecLevel !== 'L') {
            return selectVersion(byteLen, 'L');
        }
        throw new Error('QR payload exceeds Version 10 capacity (' + byteLen + ' bytes)');
    }

    function encodeDataCodewords(bytes, version, dataCapacity) {
        var bits = [];
        function pushBits(val, len) {
            for (var i = len - 1; i >= 0; i--) {
                bits.push((val >> i) & 1);
            }
        }

        // Mode indicator: Byte = 0100
        pushBits(0x4, 4);
        // Character count indicator
        pushBits(bytes.length, version >= 10 ? 16 : 8);
        // Data bytes
        for (var i = 0; i < bytes.length; i++) {
            pushBits(bytes[i], 8);
        }

        var maxBits = dataCapacity * 8;
        // Terminator (up to 4 zero bits)
        var termLen = Math.min(4, maxBits - bits.length);
        for (var t = 0; t < termLen; t++) bits.push(0);
        // Byte boundary padding
        while (bits.length % 8 !== 0) bits.push(0);

        var codewords = [];
        for (var b = 0; b < bits.length; b += 8) {
            var val = 0;
            for (var k = 0; k < 8; k++) {
                val = (val << 1) | bits[b + k];
            }
            codewords.push(val);
        }

        // Pad codewords 0xEC, 0x11 alternating
        var padIdx = 0;
        var pads = [0xec, 0x11];
        while (codewords.length < dataCapacity) {
            codewords.push(pads[padIdx & 1]);
            padIdx++;
        }
        return codewords;
    }

    function interleaveBlocks(dataCodewords, spec) {
        var ecPerBlock = spec[0];
        var g1Count = spec[1];
        var g1Data = spec[2];
        var g2Count = spec[3];
        var g2Data = spec[4];

        var dataBlocks = [];
        var ecBlocks = [];
        var offset = 0;

        for (var i = 0; i < g1Count; i++) {
            var blk1 = dataCodewords.slice(offset, offset + g1Data);
            offset += g1Data;
            dataBlocks.push(blk1);
            ecBlocks.push(rsComputeRemainder(blk1, ecPerBlock));
        }
        for (var j = 0; j < g2Count; j++) {
            var blk2 = dataCodewords.slice(offset, offset + g2Data);
            offset += g2Data;
            dataBlocks.push(blk2);
            ecBlocks.push(rsComputeRemainder(blk2, ecPerBlock));
        }

        var out = [];
        var maxDataLen = Math.max(g1Data, g2Data);
        for (var d = 0; d < maxDataLen; d++) {
            for (var bi = 0; bi < dataBlocks.length; bi++) {
                if (d < dataBlocks[bi].length) {
                    out.push(dataBlocks[bi][d]);
                }
            }
        }
        for (var e = 0; e < ecPerBlock; e++) {
            for (var ei = 0; ei < ecBlocks.length; ei++) {
                out.push(ecBlocks[ei][e]);
            }
        }
        return out;
    }

    function bchRemainder(value, poly, degree) {
        var rem = value << degree;
        var polyBits = degree + 1;
        while (rem >= (1 << degree)) {
            var shift = Math.floor(Math.log2(rem)) - (polyBits - 1);
            rem ^= poly << shift;
        }
        return rem;
    }

    function formatBits(ecBits, mask) {
        var data5 = (ecBits << 3) | mask;
        var rem = bchRemainder(data5, 0x537, 10);
        return (((data5 << 10) | rem) ^ 0x5412) & 0x7fff;
    }

    function versionBits(version) {
        var rem = bchRemainder(version, 0x1f25, 12);
        return ((version << 12) | rem) & 0x3ffff;
    }

    function buildMatrix(version, ecBits, stream) {
        var size = version * 4 + 17;
        var modules = [];
        var isFunc = [];
        for (var r = 0; r < size; r++) {
            modules.push(new Uint8Array(size));
            isFunc.push(new Uint8Array(size));
        }

        function setFunc(row, col, dark) {
            if (row < 0 || row >= size || col < 0 || col >= size) return;
            modules[row][col] = dark ? 1 : 0;
            isFunc[row][col] = 1;
        }

        // Finder patterns + 1-module white separators
        function drawFinder(top, left) {
            for (var dy = -1; dy <= 7; dy++) {
                for (var dx = -1; dx <= 7; dx++) {
                    var r = top + dy;
                    var c = left + dx;
                    if (r < 0 || r >= size || c < 0 || c >= size) continue;
                    var inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
                    var dark = false;
                    if (inOuter) {
                        var dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
                        dark = dist !== 2;
                    }
                    setFunc(r, c, dark);
                }
            }
        }
        drawFinder(0, 0);
        drawFinder(0, size - 7);
        drawFinder(size - 7, 0);

        // Timing patterns
        for (var i = 8; i < size - 8; i++) {
            var bit = (i % 2) === 0;
            if (!isFunc[6][i]) setFunc(6, i, bit);
            if (!isFunc[i][6]) setFunc(i, 6, bit);
        }

        // Alignment patterns
        var coords = ALIGN_COORDS[version] || [];
        for (var ai = 0; ai < coords.length; ai++) {
            for (var aj = 0; aj < coords.length; aj++) {
                var cr = coords[ai];
                var cc = coords[aj];
                // Skip if overlaps finder patterns
                if ((cr <= 8 && cc <= 8) || (cr <= 8 && cc >= size - 9) || (cr >= size - 9 && cc <= 8)) {
                    continue;
                }
                for (var dy = -2; dy <= 2; dy++) {
                    for (var dx = -2; dx <= 2; dx++) {
                        var dist = Math.max(Math.abs(dy), Math.abs(dx));
                        setFunc(cr + dy, cc + dx, dist !== 1);
                    }
                }
            }
        }

        // Reserve format info + dark module
        setFunc(size - 8, 8, true);
        for (var f = 0; f <= 8; f++) {
            if (f !== 6) {
                if (!isFunc[8][f]) setFunc(8, f, false);
                if (!isFunc[f][8]) setFunc(f, 8, false);
            }
        }
        for (var f2 = 0; f2 < 8; f2++) {
            if (!isFunc[8][size - 8 + f2]) setFunc(8, size - 8 + f2, false);
            if (f2 < 7 && !isFunc[size - 1 - f2][8]) setFunc(size - 1 - f2, 8, false);
        }

        // Version info (versions 7+)
        if (version >= 7) {
            var vbits = versionBits(version);
            for (var vi = 0; vi < 18; vi++) {
                var vbit = ((vbits >> vi) & 1) === 1;
                var a = Math.floor(vi / 3);
                var b = size - 11 + (vi % 3);
                setFunc(a, b, vbit);
                setFunc(b, a, vbit);
            }
        }

        // Place data bits in zigzag columns right-to-left
        var bitIdx = 0;
        var totalBits = stream.length * 8;
        var upward = true;
        for (var col = size - 1; col >= 1; col -= 2) {
            if (col === 6) col = 5;
            for (var step = 0; step < size; step++) {
                var row = upward ? (size - 1 - step) : step;
                for (var offset = 0; offset < 2; offset++) {
                    var c = col - offset;
                    if (!isFunc[row][c]) {
                        var dark = false;
                        if (bitIdx < totalBits) {
                            dark = ((stream[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
                        }
                        modules[row][c] = dark ? 1 : 0;
                        bitIdx++;
                    }
                }
            }
            upward = !upward;
        }

        // Evaluate all 8 masks and pick the lowest penalty
        var bestMask = 0;
        var bestPenalty = Infinity;
        var bestGrid = null;

        for (var m = 0; m < 8; m++) {
            var candidate = applyMaskAndFormat(modules, isFunc, size, ecBits, m);
            var penalty = computePenalty(candidate, size);
            if (penalty < bestPenalty) {
                bestPenalty = penalty;
                bestMask = m;
                bestGrid = candidate;
            }
        }

        return { size: size, version: version, mask: bestMask, modules: bestGrid };
    }

    function maskPredicate(mask, r, c) {
        switch (mask) {
            case 0: return ((r + c) % 2) === 0;
            case 1: return (r % 2) === 0;
            case 2: return (c % 3) === 0;
            case 3: return ((r + c) % 3) === 0;
            case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) % 2) === 0;
            case 5: return (((r * c) % 2) + ((r * c) % 3)) === 0;
            case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
            case 7: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
            default: return false;
        }
    }

    function applyMaskAndFormat(base, isFunc, size, ecBits, mask) {
        var grid = [];
        for (var r = 0; r < size; r++) {
            var row = new Uint8Array(size);
            for (var c = 0; c < size; c++) {
                var v = base[r][c];
                if (!isFunc[r][c] && maskPredicate(mask, r, c)) {
                    v ^= 1;
                }
                row[c] = v;
            }
            grid.push(row);
        }

        // Write 15-bit format information (MSB = bit 14, LSB = bit 0)
        var fmt = formatBits(ecBits, mask);
        function fbit(idx) {
            return (fmt >> idx) & 1;
        }

        // Copy 1 around top-left finder
        var c1Rows = [8, 8, 8, 8, 8, 8, 8, 8, 7, 5, 4, 3, 2, 1, 0];
        var c1Cols = [0, 1, 2, 3, 4, 5, 7, 8, 8, 8, 8, 8, 8, 8, 8];
        for (var i = 0; i < 15; i++) {
            grid[c1Rows[i]][c1Cols[i]] = fbit(14 - i);
        }

        // Copy 2 bottom-left (bits 14..8) and top-right (bits 7..0)
        for (var j = 0; j < 7; j++) {
            grid[size - 1 - j][8] = fbit(14 - j);
        }
        grid[size - 8][8] = 1; // Dark module
        for (var k = 0; k < 8; k++) {
            grid[8][size - 8 + k] = fbit(7 - k);
        }

        return grid;
    }

    function computePenalty(grid, size) {
        var penalty = 0;
        var r, c;

        // Rule 1: runs of >= 5 same-color modules in rows and columns
        for (r = 0; r < size; r++) {
            var runColor = grid[r][0];
            var runLen = 1;
            for (c = 1; c < size; c++) {
                if (grid[r][c] === runColor) {
                    runLen++;
                } else {
                    if (runLen >= 5) penalty += 3 + (runLen - 5);
                    runColor = grid[r][c];
                    runLen = 1;
                }
            }
            if (runLen >= 5) penalty += 3 + (runLen - 5);
        }
        for (c = 0; c < size; c++) {
            var colColor = grid[0][c];
            var colLen = 1;
            for (r = 1; r < size; r++) {
                if (grid[r][c] === colColor) {
                    colLen++;
                } else {
                    if (colLen >= 5) penalty += 3 + (colLen - 5);
                    colColor = grid[r][c];
                    colLen = 1;
                }
            }
            if (colLen >= 5) penalty += 3 + (colLen - 5);
        }

        // Rule 2: 2x2 blocks of same color
        for (r = 0; r < size - 1; r++) {
            for (c = 0; c < size - 1; c++) {
                var v = grid[r][c];
                if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
                    penalty += 3;
                }
            }
        }

        // Rule 3: finder-like patterns 1:1:3:1:1 with 4 light modules on either side
        function matchFinder(line) {
            var hits = 0;
            for (var i = 0; i <= line.length - 11; i++) {
                if (
                    line[i] === 1 && line[i + 1] === 0 && line[i + 2] === 1 &&
                    line[i + 3] === 1 && line[i + 4] === 1 && line[i + 5] === 0 &&
                    line[i + 6] === 1 && line[i + 7] === 0 && line[i + 8] === 0 &&
                    line[i + 9] === 0 && line[i + 10] === 0
                ) {
                    hits++;
                } else if (
                    line[i] === 0 && line[i + 1] === 0 && line[i + 2] === 0 &&
                    line[i + 3] === 0 && line[i + 4] === 1 && line[i + 5] === 0 &&
                    line[i + 6] === 1 && line[i + 7] === 1 && line[i + 8] === 1 &&
                    line[i + 9] === 0 && line[i + 10] === 1
                ) {
                    hits++;
                }
            }
            return hits * 40;
        }

        var colBuf = new Uint8Array(size);
        for (r = 0; r < size; r++) {
            penalty += matchFinder(grid[r]);
        }
        for (c = 0; c < size; c++) {
            for (r = 0; r < size; r++) colBuf[r] = grid[r][c];
            penalty += matchFinder(colBuf);
        }

        // Rule 4: dark module balance
        var darkCount = 0;
        for (r = 0; r < size; r++) {
            for (c = 0; c < size; c++) {
                if (grid[r][c]) darkCount++;
            }
        }
        var total = size * size;
        var percent = (darkCount * 100) / total;
        var deviation = Math.floor(Math.abs(percent - 50) / 5);
        penalty += deviation * 10;

        return penalty;
    }

    /**
     * Encode text to QR matrix.
     * @param {string} text
     * @param {{ecLevel?: 'L'|'M'}} [opts]
     */
    function encode(text, opts) {
        opts = opts || {};
        var ecLevel = (opts.ecLevel === 'L' || opts.ecLevel === 'M') ? opts.ecLevel : 'M';
        var bytes = utf8Bytes(String(text || ''));
        var sel = selectVersion(bytes.length, ecLevel);
        var spec = sel.table.versions[sel.version];
        var dataCap = totalDataCodewords(spec);
        var dataCw = encodeDataCodewords(bytes, sel.version, dataCap);
        var stream = interleaveBlocks(dataCw, spec);
        return buildMatrix(sel.version, sel.table.bits, stream);
    }

    /**
     * Render text directly to an offline crisp scalable SVG string.
     * @param {string} text
     * @param {{size?: number, quiet?: number, dark?: string, light?: string, ecLevel?: 'L'|'M'}} [opts]
     */
    function toSVG(text, opts) {
        opts = opts || {};
        var qr = encode(text, { ecLevel: opts.ecLevel || 'M' });
        var quiet = typeof opts.quiet === 'number' ? opts.quiet : 4;
        var dark = opts.dark || '#0b0f14';
        var light = opts.light || '#ffffff';
        var pxSize = opts.size || 220;
        var total = qr.size + quiet * 2;

        // Build compact SVG path merging contiguous horizontal dark runs per row
        var pathParts = [];
        for (var r = 0; r < qr.size; r++) {
            var row = qr.modules[r];
            var c = 0;
            while (c < qr.size) {
                if (row[c]) {
                    var start = c;
                    while (c < qr.size && row[c]) c++;
                    var len = c - start;
                    pathParts.push('M' + (start + quiet) + ',' + (r + quiet) + 'h' + len + 'v1h-' + len + 'z');
                } else {
                    c++;
                }
            }
        }

        return (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total +
            '" width="' + pxSize + '" height="' + pxSize +
            '" shape-rendering="crispEdges" role="img" aria-label="QR Code">' +
            '<rect width="100%" height="100%" fill="' + light + '"/>' +
            '<path d="' + pathParts.join('') + '" fill="' + dark + '"/>' +
            '</svg>'
        );
    }

    var api = {
        encode: encode,
        toSVG: toSVG
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.PTZQR = api;
})(typeof window !== 'undefined' ? window : globalThis);
