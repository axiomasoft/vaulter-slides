<?php

declare(strict_types=1);

namespace Vaulter\Slides\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
enum SlidesErrorCode: string
{
    case ResourceUnavailable = 'resource_unavailable';
    case InvalidCommand = 'invalid_command';
    case InvalidRequest = 'invalid_request';
    case PayloadTooLarge = 'payload_too_large';
    case PreconditionRequired = 'precondition_required';
    case PreconditionFailed = 'precondition_failed';
    case VersionConflict = 'version_conflict';
    case IdempotencyPayloadMismatch = 'idempotency_payload_mismatch';
    case DuplicateShapeId = 'duplicate_shape_id';
    case DuplicateSlideId = 'duplicate_slide_id';
    case UnsupportedTarget = 'unsupported_target';
    case UnsupportedContent = 'unsupported_content';
    case ExportFailed = 'export_failed';
    case CommandsDisabled = 'commands_disabled';

    public function status(): int
    {
        return match ($this) {
            self::ResourceUnavailable => 404,
            self::PayloadTooLarge => 413,
            self::PreconditionRequired => 428,
            self::PreconditionFailed => 412,
            self::VersionConflict, self::IdempotencyPayloadMismatch => 409,
            self::InvalidCommand,
            self::InvalidRequest,
            self::DuplicateShapeId,
            self::DuplicateSlideId,
            self::UnsupportedTarget,
            self::UnsupportedContent,
            self::CommandsDisabled => 422,
            self::ExportFailed => 500,
        };
    }

    public function title(): string
    {
        return match ($this) {
            self::ResourceUnavailable => 'Resource Unavailable',
            self::InvalidCommand => 'Invalid Presentation Command',
            self::InvalidRequest => 'Invalid Request',
            self::PayloadTooLarge => 'Payload Too Large',
            self::PreconditionRequired => 'Precondition Required',
            self::PreconditionFailed => 'Precondition Failed',
            self::VersionConflict => 'Version Conflict',
            self::IdempotencyPayloadMismatch => 'Idempotency Payload Mismatch',
            self::DuplicateShapeId => 'Duplicate Shape Identifier',
            self::DuplicateSlideId => 'Duplicate Slide Identifier',
            self::UnsupportedTarget => 'Unsupported Target Preserved',
            self::UnsupportedContent => 'Unsupported Presentation Content',
            self::ExportFailed => 'Presentation Export Failed',
            self::CommandsDisabled => 'Presentation Commands Disabled',
        };
    }

    public function retryable(): bool
    {
        return match ($this) {
            self::PreconditionFailed, self::VersionConflict, self::ExportFailed => true,
            default => false,
        };
    }
}
