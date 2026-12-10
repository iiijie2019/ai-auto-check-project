import { Injectable, NotFoundException } from '@nestjs/common';
import Ajv, { ValidateFunction } from 'ajv';
import { FEATURES, JsonSchema, PromptFeature } from './prompt.registry';
import { PromptStore } from './prompt.store';

@Injectable()
export class PromptService {
  private readonly ajv = new Ajv({ allErrors: true, strict: false });
  private readonly inputValidators = new Map<string, ValidateFunction>();
  private readonly outputValidators = new Map<string, ValidateFunction>();

  constructor(private readonly store: PromptStore) {
    for (const f of FEATURES) {
      this.inputValidators.set(f.id, this.compile(f.inputSchema));
      this.outputValidators.set(f.id, this.compile(f.outputSchema));
    }
  }

  private compile(schema: JsonSchema): ValidateFunction {
    return this.ajv.compile(schema as object);
  }

  list() {
    return FEATURES.map((base) => {
      const { id, name, description, version, inputSchema } = this.store.current(base);
      return { id, name, description, version, inputSchema };
    });
  }

  get(id: string): PromptFeature {
    return this.store.current(this.getBase(id));
  }

  getBase(id: string): PromptFeature {
    const feature = FEATURES.find((f) => f.id === id);
    if (!feature) throw new NotFoundException(`未知功能: ${id}`);
    return feature;
  }

  validateInput(feature: PromptFeature, input: unknown): { ok: boolean; errors: string } {
    const validate = this.inputValidators.get(feature.id)!;
    if (validate(input)) return { ok: true, errors: '' };
    return { ok: false, errors: this.ajv.errorsText(validate.errors, { separator: '; ' }) };
  }

  validateOutput(feature: PromptFeature, output: unknown): { ok: boolean; errors: string } {
    const validate = this.outputValidators.get(feature.id)!;
    if (validate(output)) return { ok: true, errors: '' };
    return { ok: false, errors: this.ajv.errorsText(validate.errors, { separator: '; ' }) };
  }

  render(feature: PromptFeature, input: Record<string, unknown>): string {
    return feature.userTemplate.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
      const value = input[key];
      if (value === undefined || value === null) return '';
      return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    });
  }
}
