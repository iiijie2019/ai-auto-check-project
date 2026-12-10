import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { InvokeService } from '../invoke/invoke.service';
import type { PromptFeature } from '../prompt/prompt.registry';
import { PromptService } from '../prompt/prompt.service';
import { PromptStore } from '../prompt/prompt.store';
import type { PromptDraft } from '../prompt/prompt.store';
import type {
  PublishPromptDto,
  ReviewRunDto,
  RollbackPromptDto,
  SaveSampleDto,
  TrialDto,
} from './workbench.dto';

@Injectable()
export class WorkbenchService {
  constructor(
    private readonly prompts: PromptService,
    private readonly store: PromptStore,
    private readonly invoke: InvokeService,
  ) {}

  details(featureId: string) {
    return this.store.details(this.prompts.getBase(featureId));
  }

  preview(featureId: string, dto: TrialDto) {
    return this.prepareTrial(this.prompts.get(featureId), dto).messages;
  }

  async compare(featureId: string, dto: TrialDto) {
    const base = this.prompts.getBase(featureId);
    const current = this.store.current(base);
    const createdAt = new Date().toISOString();
    const { draft, messages } = this.prepareTrial(current, dto);
    const [baseline, draftResult] = await Promise.all([
      this.invoke.runTrial(current, messages.baseline),
      this.invoke.runTrial(draft, messages.draft),
    ]);

    return this.store.saveRun(base, {
      id: randomUUID(),
      createdAt,
      version: current.version,
      input: dto.input,
      baseline,
      draft: draftResult,
      prompts: {
        baseline: this.promptSnapshot(current),
        draft: this.promptSnapshot(draft),
      },
    });
  }

  saveSample(featureId: string, dto: SaveSampleDto) {
    const base = this.prompts.getBase(featureId);
    this.invoke.assertValidInput(base, dto.input);
    return this.store.saveSample(base, dto);
  }

  reviewRun(featureId: string, runId: string, dto: ReviewRunDto) {
    return this.store.reviewRun(this.prompts.getBase(featureId), runId, dto);
  }

  publish(featureId: string, dto: PublishPromptDto) {
    return this.store.publish(this.prompts.getBase(featureId), dto.draft, dto.expectedVersion);
  }

  rollback(featureId: string, dto: RollbackPromptDto) {
    return this.store.rollback(this.prompts.getBase(featureId), dto.version, dto.expectedVersion);
  }

  private prepareTrial(current: PromptFeature, dto: TrialDto) {
    const draft = { ...current, ...dto.draft };
    return {
      draft,
      messages: {
        baseline: this.invoke.buildMessages(current, dto.input),
        draft: this.invoke.buildMessages(draft, dto.input),
      },
    };
  }

  private promptSnapshot(feature: PromptFeature): PromptDraft {
    return {
      system: feature.system,
      userTemplate: feature.userTemplate,
      temperature: feature.temperature ?? 0.3,
    };
  }
}
