import { Type } from 'class-transformer';
import {
  IsIn,
  IsNumber,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { PromptDraft, PromptReview, PromptSample } from '../prompt/prompt.store';

class PromptDraftDto implements PromptDraft {
  @IsString()
  @Matches(/\S/)
  @MaxLength(20_000)
  system!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(20_000)
  userTemplate!: string;

  @IsNumber()
  @Min(0)
  @Max(2)
  temperature!: number;
}

class DraftDto {
  @IsObject()
  @ValidateNested()
  @Type(() => PromptDraftDto)
  draft!: PromptDraftDto;
}

export class TrialDto extends DraftDto {
  @IsObject()
  input!: Record<string, unknown>;
}

export class PublishPromptDto extends DraftDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  expectedVersion!: string;
}

export class RollbackPromptDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  version!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  expectedVersion!: string;
}

export class SaveSampleDto implements Omit<PromptSample, 'id'> {
  @IsString()
  @Matches(/\S/)
  @MaxLength(160)
  name!: string;

  @IsObject()
  input!: Record<string, unknown>;

  @IsString()
  @Matches(/\S/)
  @MaxLength(4_000)
  expected!: string;
}

export class ReviewRunDto implements PromptReview {
  @IsIn(['pass', 'fail'])
  baseline!: PromptReview['baseline'];

  @IsIn(['pass', 'fail'])
  draft!: PromptReview['draft'];

  @ValidateIf((_dto, note) => note !== undefined)
  @IsString()
  @MaxLength(4_000)
  note?: string;
}
