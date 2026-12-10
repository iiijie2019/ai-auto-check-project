import { CellValue, Workbook, Worksheet } from 'exceljs';
import type { VideoBatchSnapshot } from './video-review.types';

type VideoFile = VideoBatchSnapshot['files'][number];
type VideoIssue = VideoFile['issues'][number];

const STATUS: Record<VideoFile['status'], string> = {
  awaiting_file: '待审核',
  queued: '排队中',
  running: '审核中',
  completed: '审核完成',
  failed: '审核失败',
  skipped: '已跳过',
};

const CONCLUSION: Record<NonNullable<VideoFile['conclusion']>, string> = {
  clear: '未发现异常',
  review: '需复核',
  rerecord: '建议重录',
};

const COVERAGE: Record<NonNullable<VideoFile['reviewCoverage']>, string> = {
  local_rules: '本机规则检测',
  vision: '本机规则与 AI 复核',
  vision_failed: '本机规则检测（AI 复核失败）',
};

const SEVERITY: Record<VideoIssue['severity'], string> = {
  info: '提示',
  review: '需复核',
  critical: '严重',
};

const SOURCE: Record<VideoIssue['source'], string> = {
  rule: '本机规则',
  vision: 'AI 复核',
  inventory: '机位清点',
};

const FONT = { name: 'Helvetica Neue', size: 10, color: { argb: 'FF233B50' } };
const HEADER_ROW = 7;
const FIRST_COLUMN = 2;
const DURATION_FORMAT = '[h]:mm:ss.0';
const DATE_FORMAT = 'yyyy-mm-dd hh:mm:ss';
const SECONDS_PER_DAY = 86_400;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1_000;

interface ReportColumn {
  label: string;
  width: number;
  format?: string;
}

const RESULT_COLUMNS: ReportColumn[] = [
  { label: '视频名称', width: 28 },
  { label: '相对路径', width: 36 },
  { label: '审核时间（北京时间）', width: 24, format: DATE_FORMAT },
  { label: '审核状态', width: 15 },
  { label: '视频时长', width: 16, format: DURATION_FORMAT },
  { label: '存在的问题', width: 35 },
  { label: '异常时间段', width: 32 },
  { label: '最长连续异常', width: 16, format: DURATION_FORMAT },
  { label: '审核结论', width: 15 },
  { label: '失败原因', width: 32 },
  { label: '检测覆盖范围', width: 24 },
  { label: '规则预估有效时长', width: 20, format: DURATION_FORMAT },
  { label: '规则预估有效率', width: 18, format: '0.0%' },
];

const ISSUE_COLUMNS: ReportColumn[] = [
  { label: '视频名称', width: 28 },
  { label: '相对路径', width: 36 },
  { label: '问题类型', width: 20 },
  { label: '严重程度', width: 13 },
  { label: '开始时间', width: 16, format: DURATION_FORMAT },
  { label: '结束时间', width: 16, format: DURATION_FORMAT },
  { label: '证据', width: 58 },
  { label: '发现来源', width: 16 },
];

function excelDuration(seconds?: number): number | null {
  return Number.isFinite(seconds) && seconds >= 0 ? seconds / SECONDS_PER_DAY : null;
}

function beijingTime(isoDate?: string): Date | null {
  if (!isoDate) return null;
  const time = Date.parse(isoDate);
  // Excel stores a sortable wall-clock value without a time zone.
  return Number.isFinite(time) ? new Date(time + BEIJING_OFFSET_MS) : null;
}

function cleanText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').slice(0, 32_767);
}

function formatTimestamp(seconds: number): string {
  const deciseconds = Math.round(seconds * 10);
  const hours = Math.floor(deciseconds / 36_000);
  const minutes = Math.floor(deciseconds / 600) % 60;
  const wholeSeconds = Math.floor(deciseconds / 10) % 60;
  const time = [hours, minutes, wholeSeconds].map((part) => String(part).padStart(2, '0')).join(':');
  return deciseconds % 10 ? `${time}.${deciseconds % 10}` : time;
}

function describeIntervals(issues: readonly VideoIssue[]): string {
  const intervals = new Set<string>();
  for (const issue of issues) {
    if (excelDuration(issue.startSeconds) === null) continue;
    const start = formatTimestamp(issue.startSeconds);
    if (excelDuration(issue.endSeconds) === null || issue.endSeconds === issue.startSeconds) {
      intervals.add(start);
    } else {
      intervals.add(`${start}–${formatTimestamp(issue.endSeconds)}`);
    }
  }
  const visible = [...intervals].slice(0, 3);
  if (intervals.size > visible.length) visible.push(`另有 ${intervals.size - visible.length} 段，见异常明细`);
  return visible.join('\n');
}

function countLines(value: string, columnWidth: number): number {
  const capacity = Math.max(1, columnWidth - 4);
  return value.split('\n').reduce((lines, text) => {
    const units = [...text].reduce((width, character) => width + (character.charCodeAt(0) > 0xff ? 2 : 1), 0);
    return lines + Math.max(1, Math.ceil(units / capacity));
  }, 0);
}

function createSheet(workbook: Workbook, name: string, columns: ReportColumn[], title: string, context: string): Worksheet {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', xSplit: 3, ySplit: HEADER_ROW, showGridLines: false }],
    pageSetup: {
      orientation: 'landscape',
      margins: { left: 0.25, right: 0.25, top: 0.25, bottom: 0.25, header: 0, footer: 0 },
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `1:${HEADER_ROW}`,
    },
  });
  sheet.getColumn(1).width = 2.83;
  const titleCell = sheet.getCell(2, FIRST_COLUMN);
  titleCell.value = title;
  titleCell.font = { ...FONT, size: 14, bold: true };
  titleCell.alignment = { vertical: 'middle' };
  sheet.getRow(2).height = 21;
  for (const [index, column] of columns.entries()) {
    const number = FIRST_COLUMN + index;
    sheet.getColumn(number).width = column.width;
    sheet.getCell(2, number).border = { bottom: { style: 'thin', color: { argb: 'FF9AB3C1' } } };
    const header = sheet.getCell(HEADER_ROW, number);
    header.value = column.label;
    header.font = { ...FONT, bold: true };
    header.alignment = { horizontal: 'center', vertical: 'middle' };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
  }
  sheet.getRow(HEADER_ROW).height = 18;
  const tab = sheet.getCell(3, FIRST_COLUMN);
  tab.value = name;
  tab.font = FONT;
  tab.alignment = { vertical: 'middle' };
  const note = sheet.getCell(5, FIRST_COLUMN);
  note.value = context;
  note.font = { ...FONT, italic: true };
  note.alignment = { vertical: 'middle' };
  return sheet;
}

function writeRows(sheet: Worksheet, columns: ReportColumn[], values: CellValue[][]): void {
  for (const [index, valuesForRow] of values.entries()) {
    const row = sheet.getRow(HEADER_ROW + index + 1);
    let lines = 1;
    for (const [columnIndex, column] of columns.entries()) {
      const cell = row.getCell(FIRST_COLUMN + columnIndex);
      const value = valuesForRow[columnIndex] ?? null;
      cell.value = typeof value === 'string' ? cleanText(value) || null : value;
      cell.font = FONT;
      cell.alignment = {
        horizontal: column.format ? 'right' : 'left',
        vertical: 'middle',
        indent: 1,
        wrapText: !column.format,
      };
      if (column.format) cell.numFmt = column.format;
      if (typeof cell.value === 'string') {
        lines = Math.max(lines, countLines(cell.value, column.width));
      }
    }
    row.height = Math.min(400, lines * 14);
  }
  sheet.autoFilter = {
    from: { row: HEADER_ROW, column: FIRST_COLUMN },
    to: { row: HEADER_ROW + values.length, column: FIRST_COLUMN + columns.length - 1 },
  };
}

export async function exportVideoReviewXlsx(batch: VideoBatchSnapshot): Promise<Buffer> {
  const workbook = new Workbook();
  const { total, completed, failed, skipped, estimatedDurationSeconds, estimatedValidSeconds } = batch.summary;
  const summary = `共 ${total} 个视频，完成 ${completed} 个，失败 ${failed} 个，跳过 ${skipped} 个。`;
  const estimate = estimatedDurationSeconds > 0
    ? `本机规则预估有效率 ${(100 * estimatedValidSeconds / estimatedDurationSeconds).toFixed(1)}%。按已完成且可读取的视频时长加权，短片按 0 有效时长计入。`
    : '本批次无可统计的实录时长。';
  const result = createSheet(
    workbook,
    '审核结果',
    RESULT_COLUMNS,
    '视频预审报告',
    summary + estimate,
  );
  const details = createSheet(
    workbook,
    '异常明细',
    ISSUE_COLUMNS,
    '视频异常记录',
    '开始和结束时间以各视频起点为准。',
  );

  const results: CellValue[][] = [];
  const findings: CellValue[][] = [];
  for (const file of batch.files) {
    const duration = excelDuration(file.durationSeconds);
    const validDuration = excelDuration(file.estimatedValidSeconds);
    const validRate = duration > 0 && validDuration !== null && validDuration <= duration
      ? validDuration / duration
      : null;
    results.push([
      file.name,
      file.path,
      beijingTime(file.auditedAt),
      STATUS[file.status],
      duration,
      [...new Set(file.issues.map((issue) => issue.label))].join('、'),
      describeIntervals(file.issues),
      excelDuration(file.longestInvalidSeconds),
      file.conclusion ? CONCLUSION[file.conclusion] : null,
      file.error ?? null,
      [file.reviewCoverage && COVERAGE[file.reviewCoverage], file.reviewNote].filter(Boolean).join('\n'),
      validDuration,
      validRate,
    ]);
    for (const issue of file.issues) {
      findings.push([
        file.name,
        file.path,
        issue.label,
        SEVERITY[issue.severity],
        excelDuration(issue.startSeconds),
        excelDuration(issue.endSeconds),
        issue.evidence,
        SOURCE[issue.source],
      ]);
    }
  }

  writeRows(result, RESULT_COLUMNS, results);
  writeRows(details, ISSUE_COLUMNS, findings);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
