<?php

declare(strict_types=1);

namespace Vaulter\Slides;

use Illuminate\Support\ServiceProvider;
use Override;
use Packman\Attributes\Api;
use Vaulter\Modules\OffersModules;

/**
 * Vaulter Slides — registers the presentations module with Vaulter's kernel.
 */
#[Api(since: '1.0')]
final class VaulterSlidesServiceProvider extends ServiceProvider
{
    use OffersModules;

    #[Override]
    public function register(): void
    {
        if ($this->moduleProviderRegistered()) {
            return;
        }

        $this->mergeConfigFrom(dirname(__DIR__).'/config/vaulter-slides.php', 'vaulter-slides');
        $this->offerModule(SlidesModule::class);
    }

    public function boot(): void
    {
        if ($this->moduleProviderBooted()) {
            return;
        }

        $this->markModuleProviderBooted();
    }
}
