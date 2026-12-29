<?php

declare(strict_types=1);

namespace Vaulter\Slides\Support;

use JsonException;
use stdClass;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;

final class StrictJson
{
    private const int MAX_SAFE = 9_007_199_254_740_991;

    private const int MAX_DEPTH = 128;

    private int $i = 0;

    private function __construct(private readonly string $s) {}

    public static function decode(string $text): mixed
    {
        if (!mb_check_encoding($text, 'UTF-8')) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'JSON payload is not valid UTF-8.');
        }
        $parser = new self($text);
        $value = $parser->value(0);
        $parser->ws();
        if ($parser->i !== strlen($text)) {
            $parser->fail('trailing data');
        }

        return $value;
    }

    public static function decodeObject(string $text): stdClass
    {
        $decoded = self::decode($text);
        if (!$decoded instanceof stdClass) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'JSON payload must be an object.');
        }

        return $decoded;
    }

    private function fail(string $why): never
    {
        throw new SlidesProblem(SlidesErrorCode::InvalidRequest, sprintf('Malformed JSON (%s at offset %d).', $why, $this->i));
    }

    private function ws(): void
    {
        $this->i += strspn($this->s, " \t\n\r", $this->i);
    }

    private function string(): string
    {
        $start = $this->i++;
        $length = strlen($this->s);
        while ($this->i < $length) {
            $this->i += strcspn($this->s, '"\\', $this->i);
            $next = $this->s[$this->i] ?? null;
            if ($next === '"') {
                $token = substr($this->s, $start, ++$this->i - $start);
                try {
                    $decoded = json_decode($token, false, 2, JSON_THROW_ON_ERROR);
                    if (is_string($decoded)) {
                        return $decoded;
                    }
                } catch (JsonException) {
                    $this->fail('invalid string escape');
                }
                break;
            }
            if ($next !== '\\') {
                break;
            }
            $this->i += 2;
        }
        $this->fail('invalid string');
    }

    private function value(int $depth): mixed
    {
        if ($depth > self::MAX_DEPTH) {
            $this->fail('nesting too deep');
        }
        $this->ws();
        $c = $this->s[$this->i] ?? '';
        if ($c === '{') {
            $this->i++;
            $out = new stdClass;
            $seen = [];
            $this->ws();
            if (($this->s[$this->i] ?? '') === '}') {
                $this->i++;

                return $out;
            }
            while (true) {
                $this->ws();
                if (($this->s[$this->i] ?? '') !== '"') {
                    $this->fail('expected object key');
                }
                $key = $this->string();
                if (isset($seen[$key])) {
                    $this->fail('duplicate object key');
                }
                $seen[$key] = true;
                $this->ws();
                if (($this->s[$this->i++] ?? '') !== ':') {
                    $this->fail('expected colon');
                }
                $out->{$key} = $this->value($depth + 1);
                $this->ws();
                $sep = $this->s[$this->i++] ?? '';
                if ($sep === '}') {
                    return $out;
                }
                if ($sep !== ',') {
                    $this->fail('expected comma');
                }
            }
        }
        if ($c === '[') {
            $this->i++;
            $out = [];
            $this->ws();
            if (($this->s[$this->i] ?? '') === ']') {
                $this->i++;

                return $out;
            }
            while (true) {
                $out[] = $this->value($depth + 1);
                $this->ws();
                $sep = $this->s[$this->i++] ?? '';
                if ($sep === ']') {
                    return $out;
                }
                if ($sep !== ',') {
                    $this->fail('expected comma');
                }
            }
        }
        if ($c === '"') {
            return $this->string();
        }
        foreach (['true' => true, 'false' => false, 'null' => null] as $word => $literal) {
            if (substr_compare($this->s, $word, $this->i, strlen($word)) === 0) {
                $this->i += strlen($word);

                return $literal;
            }
        }
        if (preg_match('/-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/A', $this->s, $m, 0, $this->i) !== 1) {
            $this->fail('unexpected token');
        }
        $this->i += strlen($m[0]);
        $isInteger = ($m[1] ?? '') === '' && ($m[2] ?? '') === '';
        if ($isInteger) {
            $digits = ltrim($m[0], '-');
            if (strlen($digits) <= 16 && (int) $digits <= self::MAX_SAFE) {
                return (int) $m[0];
            }
            $float = (float) $m[0];
            if (!is_finite($float) || CanonicalJson::encode($float) !== $m[0]) {
                $this->fail('integer outside safe range');
            }

            return $float;
        }
        $float = (float) $m[0];
        if (!is_finite($float)) {
            $this->fail('non-finite number');
        }

        return $float;
    }
}
