<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Route;
use Vaulter\Configuration\RoutesOptions;
use Vaulter\Slides\Http\PresentationCommandController;
use Vaulter\Slides\Http\PresentationController;
use Vaulter\Slides\Http\PresentationExportController;

$prefix = config('vaulter-slides.prefix', 'api/vaulter-slides/v1');

Route::prefix(is_string($prefix) && $prefix !== '' ? $prefix : 'api/vaulter-slides/v1')
    ->name('vaulter.slides.v1.')
    ->middleware(app(RoutesOptions::class)->authenticatedMiddleware())
    ->where([
        'drive' => '[A-Za-z0-9_-]+',
        'node' => '[A-Za-z0-9_-]+',
        'command' => '[A-Za-z0-9._:-]+',
        'job' => '[0-9a-fA-F-]+',
    ])
    ->group(static function (): void {
        Route::post('drives/{drive}/presentations', [PresentationController::class, 'create'])->name('create');
        Route::get('presentations/{node}', [PresentationController::class, 'show'])->name('show');
        Route::get('presentations/{node}/outline', [PresentationController::class, 'outline'])->name('outline');
        Route::post('presentations/{node}/commands', [PresentationCommandController::class, 'commit'])->name('commands.commit');
        Route::get('presentations/{node}/commands/{command}', [PresentationCommandController::class, 'status'])->name('commands.status');
        Route::post('presentations/{node}/exports', [PresentationExportController::class, 'store'])->name('exports.store');
        Route::get('presentations/{node}/exports/{job}', [PresentationExportController::class, 'show'])->name('exports.show');
        Route::get('presentations/{node}/exports/{job}/download', [PresentationExportController::class, 'download'])->name('exports.download');
    });
