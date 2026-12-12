import { CellValue, Workbook, Worksheet } from 'exceljs';
import type { VideoBatchSnapshot } from './video-review.types';

type VideoFile = VideoBatchSnapshot['files'][number];
type VideoIssue = VideoFile['issues'][number];

const STATUS: Record<VideoFile['status'], string> = {
  awaiting_file: '待审核',
  receiving_file: '上传中',
  queued: '排队中',
  running: '审核中',
  completed: '审核完成',
  failed: '审核失败',
  skipped: '已跳过',
  unreviewed: '未审核',
  inventory_only: '仅完整性清点',
};

const CLIP_KIND: Record<NonNullable<VideoFile['clipKind']>, string> = { fragment: '碎片', tail: '尾片' };

const COVERAGE: Record<NonNullable<VideoFile['reviewCoverage']>, string> = {
  local_rules: '服务端文件与解码检查',
  vision: 'DeepSeek 画面复核完成',
  vision_failed: 'DeepSeek 画面复核未完成',
};

const SEVERITY: Record<VideoIssue['severity'], string> = {
  info: '提示',
  review: '需复核',
  critical: '严重',
};

const SOURCE: Record<VideoIssue['source'], string> = {
  rule: '服务端文件与时长检查',
  vision: 'DeepSeek 画面复核',
  inventory: '机位清点',
};

const FONT = { name: 'Helvetica Neue', size: 10, color: { argb: 'FF1F2D3D' } };
const FONT_MUTED = { name: 'Helvetica Neue', size: 10, color: { argb: 'FF64748B' } };
const BRAND = 'FF21583F';
const BRAND_DARK = 'FF18452F';
const BRAND_PALE = 'FFEAF3EA';
const ROW_ALT = 'FFF7FAF7';
const BORDER = 'FFDCE5DC';
const TONE = {
  good: { bg: 'FFE7F2E9', fg: 'FF1B6B3A' },
  warn: { bg: 'FFFFF2DC', fg: 'FF9A5B0B' },
  bad: { bg: 'FFFCE8E4', fg: 'FFB3372C' },
  info: { bg: 'FFE9F0F7', fg: 'FF2A5B82' },
};
const RESULT_HEADER_ROW = 8;
const ISSUE_HEADER_ROW = 6;
const FIRST_COLUMN = 2;
const DURATION_FORMAT = '[h]:mm:ss.0';
const DATE_FORMAT = 'yyyy-mm-dd hh:mm:ss';
const PERCENT_FORMAT = '0.0%';
const SECONDS_PER_DAY = 86_400;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1_000;

interface ReportColumn {
  label: string;
  width: number;
  format?: string;
  emphasis?: 'status' | 'severity' | 'error';
}

const RESULT_COLUMNS: ReportColumn[] = [
  { label: '视频名称', width: 24 },
  { label: '相对路径', width: 30 },
  { label: '审核时间（北京时间）', width: 23, format: DATE_FORMAT },
  { label: '审核状态', width: 13, emphasis: 'status' },
  { label: '视频时长', width: 16, format: '[h]:mm:ss.000' },
  { label: '存在的问题', width: 26 },
  { label: '异常时间段', width: 29 },
  { label: '合格率', width: 14, format: PERCENT_FORMAT },
  { label: '失败原因', width: 30, emphasis: 'error' },
  { label: '检测覆盖范围', width: 24 },
  { label: '预估有效时长', width: 16, format: DURATION_FORMAT },
  { label: '预估不合格时长', width: 17, format: DURATION_FORMAT },
  { label: '片段标注', width: 13 },
];

const ISSUE_COLUMNS: ReportColumn[] = [
  { label: '视频名称', width: 24 },
  { label: '相对路径', width: 30 },
  { label: '问题类型', width: 19 },
  { label: '严重程度', width: 13, emphasis: 'severity' },
  { label: '开始时间', width: 13, format: DURATION_FORMAT },
  { label: '结束时间', width: 13, format: DURATION_FORMAT },
  { label: '持续时长', width: 13, format: DURATION_FORMAT },
  { label: '证据', width: 50 },
  { label: '发现来源', width: 20 },
];

const INVENTORY_COLUMNS: ReportColumn[] = [
  { label: '视频名称', width: 24 },
  { label: '相对路径', width: 30 },
  { label: '机位', width: 14 },
  { label: '文件大小（字节）', width: 17, format: '#,##0' },
  { label: '清点结果', width: 28 },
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

function createSheet(workbook: Workbook, name: string, columns: ReportColumn[], title: string, headerRow: number): Worksheet {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', xSplit: 3, ySplit: headerRow, showGridLines: false }],
    pageSetup: {
      orientation: 'landscape',
      margins: { left: 0.25, right: 0.25, top: 0.25, bottom: 0.25, header: 0, footer: 0 },
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `1:${headerRow}`,
    },
  });
  sheet.getColumn(1).width = 2.83;
  const titleCell = sheet.getCell(2, FIRST_COLUMN);
  titleCell.value = title;
  titleCell.font = { ...FONT, size: 14, bold: true, color: { argb: BRAND_DARK } };
  titleCell.alignment = { vertical: 'middle' };
  sheet.getRow(2).height = 22;

  const lastColumn = FIRST_COLUMN + columns.length - 1;
  for (let column = FIRST_COLUMN; column <= lastColumn; column++) {
    sheet.getCell(2, column).border = { bottom: { style: 'thin', color: { argb: BRAND } } };
  }

  const tabLabel = sheet.getCell(3, FIRST_COLUMN);
  tabLabel.value = name;
  tabLabel.font = FONT_MUTED;
  tabLabel.alignment = { vertical: 'middle' };

  for (const [index, column] of columns.entries()) {
    const number = FIRST_COLUMN + index;
    sheet.getColumn(number).width = column.width;
    const header = sheet.getCell(headerRow, number);
    header.value = column.label;
    header.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } };
    header.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    header.border = { right: { style: 'thin', color: { argb: 'FFFFFFFF' } } };
  }
  sheet.getRow(headerRow).height = 28;
  return sheet;
}

function writeNote(sheet: Worksheet, row: number, value: string): void {
  sheet.mergeCells(row, FIRST_COLUMN, row, FIRST_COLUMN + 1);
  const note = sheet.getCell(row, FIRST_COLUMN);
  note.value = value;
  note.font = { ...FONT_MUTED, italic: true };
  note.alignment = { vertical: 'middle', wrapText: true };
  sheet.getRow(row).height = countLines(value, sheet.getColumn(2).width + sheet.getColumn(3).width) * 14;
}

const EMPHASIS_TONE: Record<'status' | 'severity', Record<string, keyof typeof TONE>> = {
  status: { 审核完成: 'good', 审核失败: 'bad', 审核中: 'info', 排队中: 'info' },
  severity: { 提示: 'info', 需复核: 'warn', 严重: 'bad' },
};

function writeRows(sheet: Worksheet, columns: ReportColumn[], values: CellValue[][], headerRow: number): void {
  for (const [index, valuesForRow] of values.entries()) {
    const row = sheet.getRow(headerRow + index + 1);
    let lines = 1;
    for (const [columnIndex, column] of columns.entries()) {
      const cell = row.getCell(FIRST_COLUMN + columnIndex);
      const raw = valuesForRow[columnIndex] ?? null;
      const value = typeof raw === 'string' ? cleanText(raw) || null : raw;
      cell.value = value;
      cell.font = FONT;
      cell.alignment = {
        horizontal: column.format ? 'right' : 'left',
        vertical: 'middle',
        indent: 1,
        wrapText: !column.format,
      };
      if (column.format) cell.numFmt = column.format;
      cell.border = { bottom: { style: 'hair', color: { argb: BORDER } } };
      if (index % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ROW_ALT } };
      }

      if (typeof value === 'string') {
        if (column.emphasis === 'error') {
          cell.font = { ...FONT, color: { argb: TONE.bad.fg } };
        } else if (column.emphasis) {
          const tone = EMPHASIS_TONE[column.emphasis][value];
          if (tone) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TONE[tone].bg } };
            cell.font = { ...FONT, bold: true, color: { argb: TONE[tone].fg } };
          }
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        }
        lines = Math.max(lines, countLines(value, column.width));
      }
    }
    row.height = Math.min(400, Math.max(14, lines * 14));
  }
  sheet.autoFilter = {
    from: { row: headerRow, column: FIRST_COLUMN },
    to: { row: headerRow + values.length, column: FIRST_COLUMN + columns.length - 1 },
  };
}

function writeBatchSummary(sheet: Worksheet, batch: VideoBatchSnapshot): void {
  const {
    total, reviewed, unreviewed, inventoryOnly, failed, skipped, estimatedDurationSeconds, estimatedValidSeconds,
  } = batch.summary;
  const rate = estimatedDurationSeconds > 0 && Number.isFinite(estimatedValidSeconds)
    ? estimatedValidSeconds / estimatedDurationSeconds
    : null;
  const metrics: Array<{ label: string; value: number | null; format?: string; highlight?: boolean }> = [
    { label: '视频总数', value: total },
    { label: '已审核', value: reviewed },
    { label: '主机位未审核', value: unreviewed + skipped },
    { label: '审核失败', value: failed, highlight: failed > 0 },
    { label: '辅助机位已清点', value: inventoryOnly },
    { label: '预估合格率', value: rate, format: PERCENT_FORMAT },
  ];

  for (const [index, metric] of metrics.entries()) {
    const column = FIRST_COLUMN + index;
    const label = sheet.getCell(5, column);
    const value = sheet.getCell(6, column);
    label.value = metric.label;
    label.font = { ...FONT, bold: true };
    label.alignment = { horizontal: 'center', vertical: 'middle' };
    value.value = metric.value;
    value.numFmt = metric.format ?? '#,##0';
    value.font = { ...FONT, bold: true, color: { argb: metric.highlight ? TONE.bad.fg : BRAND_DARK } };
    value.alignment = { horizontal: 'center', vertical: 'middle' };
    label.fill = value.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_PALE } };
  }
  sheet.getRow(5).height = 17;
  sheet.getRow(6).height = 17;
  const stage = batch.phase === 'stopped' ? '审核已停止。' :
    batch.phase === 'completed' ? '审核已结束。' : '审核中的阶段性报告。';
  writeNote(sheet, 7, stage + '辅助机位清点结果单独列出。合格率按完成 DeepSeek 画面复核的视频实录时长加权，重叠异常合并扣减。碎片和尾片按实际审核结果计分。画面复核未完成的视频合格率留空。');
}

export async function exportVideoReviewXlsx(batch: VideoBatchSnapshot): Promise<Buffer> {
  const workbook = new Workbook();
  const result = createSheet(workbook, '审核结果', RESULT_COLUMNS, '视频预审报告', RESULT_HEADER_ROW);
  writeBatchSummary(result, batch);
  const details = createSheet(workbook, '异常明细', ISSUE_COLUMNS, '视频异常记录', ISSUE_HEADER_ROW);
  writeNote(details, 5, '画面异常由 DeepSeek 判断。开始和结束时间以各视频起点为准。');

  const results: CellValue[][] = [];
  const findings: CellValue[][] = [];
  const inventory: CellValue[][] = [];
  for (const file of batch.files) {
    if (file.status === 'inventory_only') {
      inventory.push([
        file.name,
        file.path,
        file.camera,
        file.size,
        file.error ?? '文件存在且非空',
      ]);
      continue;
    }
    if (file.status !== 'completed' && file.status !== 'failed') continue;
    const duration = excelDuration(file.durationSeconds);
    const validDuration = file.reviewCoverage === 'vision' ? excelDuration(file.estimatedValidSeconds) : null;
    const validRate = file.status === 'completed' && duration > 0 && validDuration !== null && validDuration <= duration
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
      validRate,
      file.error ?? null,
      [file.reviewCoverage && COVERAGE[file.reviewCoverage], file.reviewNote].filter(Boolean).join('\n'),
      validDuration,
      validRate === null ? null : excelDuration(file.durationSeconds - file.estimatedValidSeconds),
      CLIP_KIND[file.clipKind] ?? null,
    ]);
    for (const issue of file.issues) {
      if (issue.type === 'camera_missing') continue;
      findings.push([
        file.name,
        file.path,
        issue.label,
        SEVERITY[issue.severity],
        excelDuration(issue.startSeconds),
        excelDuration(issue.endSeconds),
        issue.endSeconds > issue.startSeconds ? excelDuration(issue.endSeconds - issue.startSeconds) : null,
        issue.evidence,
        SOURCE[issue.source],
      ]);
    }
  }
  for (const chunk of batch.chunks) {
    if (!chunk.missingCameras.length) continue;
    findings.push([
      null,
      chunk.path,
      chunk.videoCount ? '机位缺失或文件为空' : '分片缺少视频',
      SEVERITY.review,
      null,
      null,
      null,
      '未找到可用的 ' + chunk.missingCameras.join('、'),
      SOURCE.inventory,
    ]);
  }

  writeRows(result, RESULT_COLUMNS, results, RESULT_HEADER_ROW);
  writeRows(details, ISSUE_COLUMNS, findings, ISSUE_HEADER_ROW);
  if (inventory.length) {
    const inventorySheet = createSheet(workbook, '机位清点', INVENTORY_COLUMNS, '非主审机位完整性清点', ISSUE_HEADER_ROW);
    writeNote(inventorySheet, 5, '清点项为文件存在及大小。缺失机位见异常明细。');
    writeRows(inventorySheet, INVENTORY_COLUMNS, inventory, ISSUE_HEADER_ROW);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
