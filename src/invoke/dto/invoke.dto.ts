import { ArrayMaxSize, IsArray, IsObject, IsOptional, IsString } from 'class-validator';

export class InvokeDto {
  @IsString()
  feature!: string;

  @IsObject()
  input!: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  context?: Array<{ role: 'user' | 'assistant'; content: string }>;

  @IsOptional()
  @IsString()
  requestId?: string;

  @IsOptional()
  @IsString()
  model?: string;
}
