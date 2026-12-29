<?php

declare(strict_types=1);

namespace Vaulter\Slides;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use Vaulter\Modules\ModuleBindings;
use Vaulter\Slides\Content\DeckCodec;
use Vaulter\Slides\Content\DeckCommandApplier;
use Vaulter\Slides\Content\DeckProjector;
use Vaulter\Slides\Content\PptxArchiveBuilder;
use Vaulter\Slides\Contracts\SlidesExchangeOperations;
use Vaulter\Slides\Contracts\SlidesOperations;
use Vaulter\Slides\Handlers\SlidesFileHandler;
use Vaulter\Slides\Http\SlidesProblemResponder;
use Vaulter\Slides\Operations\LaravelSlidesExchangeOperations;
use Vaulter\Slides\Operations\LaravelSlidesOperations;
use Vaulter\Slides\Projections\SlidesProjectionStore;

final class SlidesBindings implements ModuleBindings
{
    public function register(Application $app): void
    {
        self::bindScopedDefault($app, DeckCodec::class, DeckCodec::class);
        self::bindScopedDefault($app, DeckProjector::class, DeckProjector::class);
        self::bindScopedDefault($app, DeckCommandApplier::class, DeckCommandApplier::class);
        self::bindScopedDefault($app, PptxArchiveBuilder::class, PptxArchiveBuilder::class);
        self::bindScopedDefault($app, SlidesProjectionStore::class, SlidesProjectionStore::class);
        self::bindScopedDefault($app, SlidesProblemResponder::class, SlidesProblemResponder::class);
        self::bindScopedDefault($app, SlidesFileHandler::class, SlidesFileHandler::class);
        self::bindScopedDefault($app, SlidesOperations::class, LaravelSlidesOperations::class);
        self::bindScopedDefault($app, SlidesExchangeOperations::class, LaravelSlidesExchangeOperations::class);

        $app->tag([SlidesFileHandler::class], 'vaulter-drive.handlers');
        $app->tag([SlidesFileHandler::class], 'vaulter.file_handlers');
    }

    public function boot(Application $app): void {}

    /**
     * @param class-string                              $contract
     * @param class-string|Closure(Application): object $concrete
     */
    private static function bindScopedDefault(Application $app, string $contract, string|Closure $concrete): void
    {
        if (!$app->bound($contract)) {
            $app->scoped($contract, $concrete);
        }
    }
}
