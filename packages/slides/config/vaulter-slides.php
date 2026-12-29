<?php

declare(strict_types=1);

return [
    'prefix' => env('SLIDES_API_PREFIX', 'api/vaulter-slides/v1'),
    'commands' => (bool) env('SLIDES_COMMANDS_ENABLED', true),
    'max_body_bytes' => (int) env('SLIDES_MAX_BODY_BYTES', 2 * 1024 * 1024),
    'max_snapshot_bytes' => (int) env('SLIDES_MAX_SNAPSHOT_BYTES', 16 * 1024 * 1024),
    'max_slides' => (int) env('SLIDES_MAX_SLIDES', 250),
    'max_shapes_per_slide' => (int) env('SLIDES_MAX_SHAPES_PER_SLIDE', 200),
    'max_group_depth' => (int) env('SLIDES_MAX_GROUP_DEPTH', 12),
    'max_table_cells' => (int) env('SLIDES_MAX_TABLE_CELLS', 2_500),
    'replay_seconds' => (int) env('SLIDES_REPLAY_SECONDS', 86_400),
    'export_keep_seconds' => (int) env('SLIDES_EXPORT_KEEP_SECONDS', 7 * 86_400),
    'stale_running_seconds' => (int) env('SLIDES_STALE_RUNNING_SECONDS', 300),
];
