"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.writeRowsFile = writeRowsFile;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
/**
 * exceljs is a large pure-JS dependency (about 270 ms and 150+ modules at require
 * time), and this module is imported by every command through the CLI ->
 * server -> dbExplorer chain. Loading it eagerly would tax even `--version`,
 * so it is only pulled in when an .xlsx file is actually written.
 */
async function loadExcelJs() {
    const loaded = await Promise.resolve().then(() => __importStar(require('exceljs')));
    return loaded.default ?? loaded;
}
function csvValue(value) {
    if (Buffer.isBuffer(value) || value instanceof Uint8Array)
        return `<blob ${Buffer.from(value).length}B>`;
    return String(value ?? '');
}
/** Excel on Windows only detects UTF-8 CSV when it starts with a BOM. */
const UTF8_BOM = '\uFEFF';
function rowsToCsv(rows) {
    const first = rows[0];
    if (!first)
        return '';
    const columns = Object.keys(first);
    const escape = (value) => `"${csvValue(value).replace(/"/g, '""')}"`;
    const lines = [columns.map(escape).join(',')];
    for (const row of rows) {
        lines.push(columns.map((column) => escape(row[column])).join(','));
    }
    return lines.join('\n');
}
async function writeRowsFile(rows, outputPath) {
    const ext = (0, node_path_1.extname)(outputPath).toLowerCase();
    if (ext === '.json') {
        (0, node_fs_1.writeFileSync)(outputPath, JSON.stringify(rows, null, 2), 'utf8');
        return;
    }
    if (ext === '.xlsx') {
        const ExcelJS = await loadExcelJs();
        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: (0, node_fs_1.createWriteStream)(outputPath) });
        const worksheet = workbook.addWorksheet('data');
        const first = rows[0];
        if (first) {
            // Every row is written through the first row's column order so a row with
            // a different key order cannot shift the data.
            const columns = Object.keys(first);
            worksheet.addRow(columns);
            for (const row of rows) {
                worksheet.addRow(columns.map((column) => row[column]));
            }
        }
        await worksheet.commit();
        await workbook.commit();
        return;
    }
    (0, node_fs_1.writeFileSync)(outputPath, rows.length ? UTF8_BOM + rowsToCsv(rows) : '', 'utf8');
}
