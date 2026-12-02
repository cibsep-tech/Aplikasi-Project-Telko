<?php
declare(strict_types=1);

return [
    'db' => [
        'host' => getenv('RB_DB_HOST') ?: '127.0.0.1',
        'port' => (int) (getenv('RB_DB_PORT') ?: 3306),
        'name' => getenv('RB_DB_NAME') ?: 'aplikasi_rb',
        'user' => getenv('RB_DB_USER') ?: 'root',
        'pass' => getenv('RB_DB_PASS') ?: '',
        'charset' => 'utf8mb4',
    ],
    'data_dir' => getenv('RB_DATA_DIR') ?: dirname(__DIR__) . '/storage',
    'source_workbook' => getenv('RB_SOURCE_WORKBOOK') ?: dirname(__DIR__) . '/storage/source/JURNAL LAPORAN KEUANGAN PT. RAIH BINTANG.xlsx',
    'cookie_secure' => strtolower((string) getenv('RB_COOKIE_SECURE')) === '1',
    'admin_password' => getenv('RB_ADMIN_PASSWORD') ?: 'admin123',
    'session_days' => 7,
];
