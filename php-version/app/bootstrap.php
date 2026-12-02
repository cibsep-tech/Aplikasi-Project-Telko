<?php
declare(strict_types=1);

define('RB_ROOT', dirname(__DIR__));

$config = require RB_ROOT . '/config/config.php';
$localConfig = RB_ROOT . '/config/config.local.php';
if (is_file($localConfig)) {
    $config = array_replace_recursive($config, require $localConfig);
}

date_default_timezone_set('Asia/Jakarta');
mb_internal_encoding('UTF-8');
ini_set('display_errors', '0');
ini_set('log_errors', '1');
error_reporting(E_ALL);

foreach ([$config['data_dir'] . '/uploads/nota', $config['data_dir'] . '/imports', $config['data_dir'] . '/source'] as $dir) {
    if (!is_dir($dir)) {
        mkdir($dir, 0775, true);
    }
}

spl_autoload_register(static function (string $class): void {
    $prefix = 'RB\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $relative = substr($class, strlen($prefix));
    $file = RB_ROOT . '/app/' . str_replace('\\', '/', $relative) . '.php';
    if (is_file($file)) {
        require $file;
    }
});

set_exception_handler(static function (Throwable $e) use ($config): void {
    error_log('[RB] ' . $e->getMessage() . ' at ' . $e->getFile() . ':' . $e->getLine());
    if (PHP_SAPI === 'cli') {
        fwrite(STDERR, $e->getMessage() . PHP_EOL);
        exit(1);
    }
    if (!headers_sent()) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
    }
    $showDetail = in_array(strtolower((string) getenv('RB_ENV')), ['local', 'development', 'test'], true);
    echo json_encode(['error' => $showDetail ? $e->getMessage() : 'Terjadi kesalahan internal'], JSON_UNESCAPED_UNICODE);
});

return $config;
