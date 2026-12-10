<?php
declare(strict_types=1);

/**
 * Logitech PTZ Pro 2 — Stream Dock Plugin Bundle Downloader
 * Packages streamdock/com.logitech.ptzpro2.sdPlugin + install-streamdock-plugin.bat + README.md
 * into Logitech-PTZ-Pro2-StreamDock-Plugin.zip.
 * Uses ZipArchive when available, with a standards-compliant pure-PHP ZIP fallback (for XAMPP default).
 */

header('Access-Control-Allow-Origin: *');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

$streamdockDir = __DIR__ . DIRECTORY_SEPARATOR . 'streamdock';
$pluginDir     = $streamdockDir . DIRECTORY_SEPARATOR . 'com.logitech.ptzpro2.sdPlugin';
$zipFilename   = 'Logitech-PTZ-Pro2-StreamDock-Plugin.zip';

if (!is_dir($pluginDir)) {
    http_response_code(404);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'ok'    => false,
        'error' => 'Stream Dock plugin directory (streamdock/com.logitech.ptzpro2.sdPlugin) was not found.',
        'code'  => 'PLUGIN_NOT_FOUND',
    ], JSON_UNESCAPED_SLASHES);
    exit;
}

/**
 * Collect all files to include in the archive: list of [absPath, zipEntryPath].
 *
 * @return array<int, array{0:string,1:string}>
 */
function ptz_collect_plugin_files(string $streamdockDir, string $pluginDir): array
{
    $entries = [];
    $skipNames = ['.ds_store', 'thumbs.db', 'desktop.ini'];

    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($pluginDir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );

    $pluginRootLen = strlen($pluginDir) + 1;
    foreach ($iterator as $fileInfo) {
        if (!$fileInfo->isFile()) {
            continue;
        }
        $baseLower = strtolower($fileInfo->getFilename());
        if (in_array($baseLower, $skipNames, true) || str_ends_with($baseLower, '.tmp')) {
            continue;
        }
        $absPath = $fileInfo->getPathname();
        $relPath = str_replace('\\', '/', substr($absPath, $pluginRootLen));
        $entries[] = [$absPath, 'com.logitech.ptzpro2.sdPlugin/' . $relPath];
    }

    foreach (['install-streamdock-plugin.bat', 'README.md'] as $extraFile) {
        $extraAbs = $streamdockDir . DIRECTORY_SEPARATOR . $extraFile;
        if (is_file($extraAbs)) {
            $entries[] = [$extraAbs, $extraFile];
        }
    }

    usort($entries, static fn(array $a, array $b): int => strcmp($a[1], $b[1]));
    return $entries;
}

/**
 * Convert Unix timestamp to MS-DOS time/date fields for ZIP headers.
 *
 * @return array{0:int,1:int}
 */
function ptz_unix_to_dos_datetime(int $timestamp): array
{
    $dt   = getdate($timestamp > 0 ? $timestamp : time());
    $year = max(1980, min(2107, (int) $dt['year']));
    $dosTime = (((int) $dt['hours']) << 11)
        | (((int) $dt['minutes']) << 5)
        | (((int) $dt['seconds']) >> 1);
    $dosDate = (($year - 1980) << 9)
        | (((int) $dt['mon']) << 5)
        | ((int) $dt['mday']);
    return [$dosTime, $dosDate];
}

/**
 * Pure-PHP PKZIP 2.0 archive builder (uses DEFLATE via gzdeflate when smaller, STORE otherwise).
 *
 * @param array<int, array{0:string,1:string}> $entries
 */
function ptz_build_zip_pure_php(array $entries): string
{
    $localBody  = '';
    $centralDir = '';
    $count      = 0;
    $hasDeflate = function_exists('gzdeflate');

    foreach ($entries as [$absPath, $zipPath]) {
        $rawData = @file_get_contents($absPath);
        if ($rawData === false) {
            continue;
        }

        $rawLen   = strlen($rawData);
        $crc      = crc32($rawData) & 0xFFFFFFFF;
        $method   = 0; // STORE
        $compData = $rawData;

        if ($hasDeflate && $rawLen > 32) {
            $deflated = @gzdeflate($rawData, 6);
            if (is_string($deflated) && strlen($deflated) < $rawLen) {
                $method   = 8; // DEFLATE
                $compData = $deflated;
            }
        }

        $compLen = strlen($compData);
        $nameLen = strlen($zipPath);
        [$dosTime, $dosDate] = ptz_unix_to_dos_datetime((int) (@filemtime($absPath) ?: time()));

        $localOffset = strlen($localBody);

        // Local file header (30 bytes + filename + compressed payload)
        $localBody .= pack(
            'VvvvvvVVVvv',
            0x04034B50, // Local file header signature
            20,         // Version needed to extract (2.0)
            0x0800,     // General purpose bit flag (UTF-8)
            $method,    // Compression method
            $dosTime,
            $dosDate,
            $crc,
            $compLen,
            $rawLen,
            $nameLen,
            0           // Extra field length
        ) . $zipPath . $compData;

        // Central directory file header (46 bytes + filename)
        $centralDir .= pack(
            'VvvvvvvVVVvvvvvVV',
            0x02014B50, // Central file header signature
            20,         // Version made by
            20,         // Version needed to extract
            0x0800,     // General purpose bit flag (UTF-8)
            $method,
            $dosTime,
            $dosDate,
            $crc,
            $compLen,
            $rawLen,
            $nameLen,
            0,          // Extra field length
            0,          // File comment length
            0,          // Disk number start
            0,          // Internal file attributes
            32,         // External file attributes (archive)
            $localOffset
        ) . $zipPath;

        $count++;
    }

    $cdOffset = strlen($localBody);
    $cdSize   = strlen($centralDir);

    // End of central directory record (22 bytes)
    $eocd = pack(
        'VvvvvVVv',
        0x06054B50, // End of central dir signature
        0,          // Number of this disk
        0,          // Disk where central directory starts
        $count,     // Entries on this disk
        $count,     // Total entries
        $cdSize,
        $cdOffset,
        0           // Comment length
    );

    return $localBody . $centralDir . $eocd;
}

$entries = ptz_collect_plugin_files($streamdockDir, $pluginDir);
if (empty($entries)) {
    http_response_code(404);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'ok'    => false,
        'error' => 'Stream Dock plugin directory is empty.',
        'code'  => 'PLUGIN_EMPTY',
    ], JSON_UNESCAPED_SLASHES);
    exit;
}

$zipBinary = null;

if (class_exists('ZipArchive')) {
    $tmpFile = tempnam(sys_get_temp_dir(), 'ptz_sd_');
    if ($tmpFile !== false) {
        $zip = new ZipArchive();
        if ($zip->open($tmpFile, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true) {
            foreach ($entries as [$absPath, $zipPath]) {
                $zip->addFile($absPath, $zipPath);
            }
            $zip->close();
            $bytes = @file_get_contents($tmpFile);
            if (is_string($bytes) && $bytes !== '') {
                $zipBinary = $bytes;
            }
        }
        @unlink($tmpFile);
    }
}

if ($zipBinary === null) {
    $zipBinary = ptz_build_zip_pure_php($entries);
}

header('Content-Type: application/zip');
header('Content-Disposition: attachment; filename="' . $zipFilename . '"');
header('Content-Length: ' . strlen($zipBinary));
header('X-Content-Type-Options: nosniff');
echo $zipBinary;
exit;
