<?php
declare(strict_types=1);

namespace RB;

final class HttpError extends \RuntimeException
{
    public int $status;

    public function __construct(string $message, int $status = 400)
    {
        parent::__construct($message);
        $this->status = $status;
    }
}

final class Response
{
    public int $status;
    public mixed $body;
    public array $headers;
    public bool $raw;

    private function __construct(int $status, mixed $body, array $headers = [], bool $raw = false)
    {
        $this->status = $status;
        $this->body = $body;
        $this->headers = $headers;
        $this->raw = $raw;
    }

    public static function json(mixed $data, int $status = 200, array $headers = []): self
    {
        return new self($status, $data, $headers);
    }

    public static function text(string $body, string $contentType = 'text/plain; charset=utf-8', int $status = 200, array $headers = []): self
    {
        return new self($status, $body, array_merge(['Content-Type' => $contentType], $headers), true);
    }

    public static function csv(string $body, string $filename): self
    {
        return self::text("\xEF\xBB\xBF" . $body, 'text/csv; charset=utf-8', 200, [
            'Content-Disposition' => 'attachment; filename="' . str_replace('"', '', $filename) . '"',
        ]);
    }

    public static function download(string $body, string $filename, string $mime = 'application/octet-stream', bool $inline = false): self
    {
        return self::text($body, $mime, 200, [
            'Content-Disposition' => ($inline ? 'inline' : 'attachment') . '; filename="' . str_replace('"', '', $filename) . '"',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    public static function send(self $response): void
    {
        http_response_code($response->status);
        foreach ($response->headers as $name => $value) {
            header($name . ': ' . $value);
        }
        if ($response->raw) {
            echo (string) $response->body;
            return;
        }
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        echo json_encode($response->body ?? null, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }
}

final class Util
{
    public static function nowIso(): string
    {
        return gmdate('Y-m-d\TH:i:s.v\Z');
    }

    public static function today(): string
    {
        return gmdate('Y-m-d');
    }

    public static function currentPeriod(): string
    {
        return gmdate('Y-m');
    }

    public static function num(mixed $value): float
    {
        if (is_string($value)) {
            $value = trim($value);
            if ($value === '') {
                return 0.0;
            }
            $value = str_replace([' ', ','], ['', '.'], $value);
        }
        return is_numeric($value) ? (float) $value : 0.0;
    }

    public static function int(mixed $value, int $default = 0): int
    {
        return is_numeric($value) ? (int) $value : $default;
    }

    public static function bool(mixed $value): bool
    {
        return in_array($value, [true, 1, '1', 'true', 'on', 'yes'], true);
    }

    public static function text(mixed $value, int $max = 0): string
    {
        $text = trim((string) ($value ?? ''));
        return $max > 0 ? mb_substr($text, 0, $max) : $text;
    }

    public static function norm(mixed $value): string
    {
        return mb_strtolower(trim(preg_replace('/\s+/u', ' ', (string) ($value ?? ''))) ?? '');
    }

    public static function e(mixed $value): string
    {
        return htmlspecialchars((string) ($value ?? ''), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }

    public static function body(): array
    {
        $raw = file_get_contents('php://input');
        if ($raw === false || trim($raw) === '') {
            return [];
        }
        if (strlen($raw) > 24 * 1024 * 1024) {
            throw new HttpError('Payload terlalu besar', 413);
        }
        try {
            $data = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            throw new HttpError('Format JSON tidak valid');
        }
        return is_array($data) ? $data : [];
    }

    public static function query(): array
    {
        return $_GET;
    }

    public static function period(mixed $value, ?string $fallback = null): string
    {
        $period = (string) ($value ?? '');
        return preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $period) ? $period : ($fallback ?? self::currentPeriod());
    }

    public static function date(mixed $value): string
    {
        $date = (string) ($value ?? '');
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            throw new HttpError('Format tanggal tidak valid');
        }
        $check = \DateTimeImmutable::createFromFormat('!Y-m-d', $date);
        if (!$check || $check->format('Y-m-d') !== $date) {
            throw new HttpError('Tanggal tidak valid');
        }
        return $date;
    }

    public static function slug(string $value, int $max = 60): string
    {
        $slug = strtolower(trim((string) preg_replace('/[^A-Za-z0-9]+/', '-', $value), '-'));
        return mb_substr($slug, 0, $max) ?: 'project';
    }

    public static function csvCell(mixed $value): string
    {
        $text = (string) ($value ?? '');
        return preg_match('/[;"\r\n]/', $text) ? '"' . str_replace('"', '""', $text) . '"' : $text;
    }

    public static function csvRow(array $values): string
    {
        return implode(';', array_map([self::class, 'csvCell'], $values));
    }

    public static function castRow(array $row): array
    {
        $ints = ['id', 'regional_id', 'user_id', 'active', 'level', 'line_no', 'submission_id', 'approver_user_id', 'created_by', 'nota_size', 'size', 'total_rows', 'imported_rows', 'history_id', 'user_count', 'submission_count', 'journal_count', 'step_count', 'item_count', 'child_count', 'tx', 'count', 'total', 'valid', 'invalid', 'truncated', 'failed', 'imported', 'skipped_invalid', 'skipped_duplicate', 'replaced', 'deleted', 'year', 'month'];
        $floats = ['saldo_awal', 'total_amount', 'requested_amount', 'approved_amount', 'week1', 'week2', 'week3', 'week4', 'debit', 'credit', 'amount', 'opening', 'balance', 'balance_after', 'budget', 'remaining'];
        foreach ($ints as $key) {
            if (array_key_exists($key, $row) && $row[$key] !== null && is_numeric($row[$key])) {
                $row[$key] = (int) $row[$key];
            }
        }
        foreach ($floats as $key) {
            if (array_key_exists($key, $row) && $row[$key] !== null && is_numeric($row[$key])) {
                $row[$key] = (float) $row[$key];
            }
        }
        return $row;
    }

    public static function castRows(array $rows): array
    {
        return array_map([self::class, 'castRow'], $rows);
    }

    public static function redirect(string $url, int $status = 302): never
    {
        header('Location: ' . $url, true, $status);
        exit;
    }
}
