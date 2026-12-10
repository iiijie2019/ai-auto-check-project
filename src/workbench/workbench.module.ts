import { Module } from '@nestjs/common';
import { InvokeModule } from '../invoke/invoke.module';
import { PromptModule } from '../prompt/prompt.module';
import { WorkbenchController } from './workbench.controller';
import { WorkbenchGuard } from './workbench.guard';
import { WorkbenchService } from './workbench.service';

@Module({
  imports: [InvokeModule, PromptModule],
  controllers: [WorkbenchController],
  providers: [WorkbenchGuard, WorkbenchService],
})
export class WorkbenchModule {}
