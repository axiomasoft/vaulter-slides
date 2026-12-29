<?php

declare(strict_types=1);

namespace Vaulter\Slides\Contracts;

use Packman\Attributes\Api;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Slides\Data\SlidesCommandInput;

#[Api(since: '1.0')]
interface SlidesOperations
{
    /**
     * Create a new presentation document inside a drive, optionally initialized from slides or a template node.
     *
     * @param  array<string, mixed>|null $initialDeck
     * @return array<string, mixed>
     */
    public function create(
        DriveContext $context,
        string $name,
        ?string $parentId = null,
        ?array $initialDeck = null,
        ?string $templateNodeId = null,
        ?DriveContext $templateContext = null,
    ): array;

    /**
     * Read a presentation projected strictly by role (`presenter` or `audience`).
     *
     * @return array<string, mixed>
     */
    public function show(DriveContext $context, string $nodeId, string $role = 'presenter'): array;

    /**
     * Read the fast projection outline & notes index, filtered by role (`presenter` or `audience`).
     *
     * @return array<string, mixed>
     */
    public function outline(DriveContext $context, string $nodeId, string $role = 'presenter'): array;

    /**
     * Commit one optimistic-concurrency, idempotent presentation command inside AtomicDocumentMutation.
     *
     * @return array<string, mixed>
     */
    public function commit(DriveContext $context, string $nodeId, SlidesCommandInput $command): array;

    /**
     * Lookup command receipt/status for a node and command_id.
     *
     * @return array<string, mixed>
     */
    public function commandStatus(DriveContext $context, string $nodeId, string $commandId): array;
}
