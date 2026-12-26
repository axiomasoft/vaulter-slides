<?php

declare(strict_types=1);

use Illuminate\Container\Container;
use Vaulter\Schema\VaulterMigration;
use Vaulter\Slides\Schema\SlidesSchema;

return new class extends VaulterMigration
{
    public function up(): void
    {
        Container::getInstance()->make(SlidesSchema::class)->create('slides_exchange_jobs');
    }

    public function down(): void
    {
        Container::getInstance()->make(SlidesSchema::class)->drop('slides_exchange_jobs');
    }
};
