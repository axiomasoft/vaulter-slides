<?php

declare(strict_types=1);

namespace Vaulter\Slides\Configuration;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class SlidesLimits
{
    public function __construct(
        public int $maxBodyBytes = 2 * 1024 * 1024,
        public int $maxSnapshotBytes = 16 * 1024 * 1024,
        public int $maxSlides = 250,
        public int $maxShapesPerSlide = 200,
        public int $maxGroupDepth = 12,
        public int $maxTableCells = 2_500,
        public int $replaySeconds = 86_400,
        public int $exportKeepSeconds = 7 * 86_400,
        public int $staleRunningSeconds = 300,
    ) {}

    public static function fromConfig(): self
    {
        return new self(
            maxBodyBytes: self::positiveInt('vaulter-slides.max_body_bytes', 2 * 1024 * 1024),
            maxSnapshotBytes: self::positiveInt('vaulter-slides.max_snapshot_bytes', 16 * 1024 * 1024),
            maxSlides: self::positiveInt('vaulter-slides.max_slides', 250),
            maxShapesPerSlide: self::positiveInt('vaulter-slides.max_shapes_per_slide', 200),
            maxGroupDepth: self::positiveInt('vaulter-slides.max_group_depth', 12),
            maxTableCells: self::positiveInt('vaulter-slides.max_table_cells', 2_500),
            replaySeconds: self::positiveInt('vaulter-slides.replay_seconds', 86_400),
            exportKeepSeconds: self::positiveInt('vaulter-slides.export_keep_seconds', 7 * 86_400),
            staleRunningSeconds: self::positiveInt('vaulter-slides.stale_running_seconds', 300),
        );
    }

    private static function positiveInt(string $key, int $default): int
    {
        if (!function_exists('app') || !function_exists('config') || !app()->bound('config')) {
            return $default;
        }
        $value = config($key, $default);

        return is_int($value) && $value > 0 ? $value : $default;
    }
}
