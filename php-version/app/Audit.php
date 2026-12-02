<?php
declare(strict_types=1);

namespace RB;

final class Audit
{
    public static function log(?array $user, string $action, string $entity, mixed $entityId = null, string $detail = ''): void
    {
        Database::insert('audit_log', [
            'user_id' => $user['id'] ?? null,
            'user_name' => $user['name'] ?? 'system',
            'action' => $action,
            'entity' => $entity,
            'entity_id' => (string) ($entityId ?? ''),
            'detail' => $detail,
            'created_at' => Util::nowIso(),
        ]);
    }

    public static function setting(string $key, string $fallback = ''): string
    {
        return (string) Database::value('SELECT value FROM settings WHERE `key` = ? LIMIT 1', [$key], $fallback);
    }

    public static function setSetting(string $key, mixed $value): void
    {
        Database::query('INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)', [$key, (string) ($value ?? '')]);
    }
}
