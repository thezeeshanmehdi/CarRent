import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

const rs = (n) => 'Rs ' + Math.round(n || 0).toLocaleString('en-US');

const URDU_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function hasUrdu(text) {
  return typeof text === 'string' && URDU_RE.test(text);
}

function formatCarLabel(car) {
  if (!car) return '';
  const name = (car.name || '').trim();
  const number = (car.number || '').trim();
  if (name && number) return `${name} (${number})`;
  return name || number || '';
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

let calibriCache = null;
let calibriPromise = null;
let urduFontPromise = null;

async function loadCalibriFonts() {
  if (calibriCache) return calibriCache;
  if (calibriPromise) return calibriPromise;
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return null;

  calibriPromise = (async () => {
    try {
      const [regRes, boldRes] = await Promise.all([
        fetch('/fonts/calibri.ttf'),
        fetch('/fonts/calibrib.ttf')
      ]);
      if (!regRes.ok || !boldRes.ok) return null;
      const [regBuf, boldBuf] = await Promise.all([
        regRes.arrayBuffer(),
        boldRes.arrayBuffer()
      ]);

      if (typeof FontFace !== 'undefined' && typeof document !== 'undefined') {
        try {
          const calFace = new FontFace('CalibriPDF', regBuf);
          await calFace.load();
          document.fonts.add(calFace);
        } catch {
          // Non-fatal if FontFace fails for Calibri canvas fallback
        }
      }

      calibriCache = {
        regular: arrayBufferToBase64(regBuf),
        bold: arrayBufferToBase64(boldBuf)
      };
      return calibriCache;
    } catch (err) {
      console.warn('Could not load Calibri fonts, falling back to Helvetica:', err);
      return null;
    } finally {
      calibriPromise = null;
    }
  })();

  return calibriPromise;
}

async function ensureUrduFontLoaded() {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return false;
  if (urduFontPromise) return urduFontPromise;

  urduFontPromise = (async () => {
    try {
      const face = new FontFace('JameelNoori', 'url(/fonts/jameel-noori-nastaleeq.ttf)');
      const loaded = await face.load();
      document.fonts.add(loaded);
      await document.fonts.ready;
      return true;
    } catch (err) {
      console.warn('Could not load Jameel Noori Nastaleeq font:', err);
      urduFontPromise = null;
      return false;
    }
  })();

  return urduFontPromise;
}

function registerDocFonts(doc, calibriFonts) {
  if (calibriFonts?.regular && calibriFonts?.bold) {
    doc.addFileToVFS('calibri.ttf', calibriFonts.regular);
    doc.addFont('calibri.ttf', 'Calibri', 'normal');
    doc.addFileToVFS('calibrib.ttf', calibriFonts.bold);
    doc.addFont('calibrib.ttf', 'Calibri', 'bold');
    return 'Calibri';
  }
  return 'helvetica';
}

function renderUrduImage(text, maxWidthMm, { fontSizePt = 10.5, color = 'rgb(60, 75, 85)', align = 'right' } = {}) {
  if (typeof document === 'undefined' || !text) return null;
  const PX_PER_MM = 12;
  const fontSizePx = fontSizePt * (25.4 / 72) * PX_PER_MM;
  const maxWidthPx = Math.max(24, Math.floor(maxWidthMm * PX_PER_MM));
  const hPadPx = 6;
  const usableWidthPx = Math.max(12, maxWidthPx - hPadPx * 2);
  const fontSpec = `${fontSizePx}px "JameelNoori", "CalibriPDF", sans-serif`;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.font = fontSpec;

  const lines = [];
  const paragraphs = String(text).split(/\r?\n/);
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= usableWidthPx) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        if (ctx.measureText(word).width <= usableWidthPx) {
          current = word;
        } else {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width > usableWidthPx && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) lines.push(current);
  }

  if (lines.length === 0) return null;

  let maxLineWidthPx = 12;
  for (const line of lines) {
    maxLineWidthPx = Math.max(maxLineWidthPx, ctx.measureText(line).width);
  }

  const canvasWidthPx = Math.min(maxWidthPx, Math.ceil(maxLineWidthPx + hPadPx * 2));
  const lineHeightPx = Math.ceil(fontSizePx * 1.55);
  const vPadPx = Math.ceil(fontSizePx * 0.22);
  const canvasHeightPx = Math.max(lineHeightPx, vPadPx * 2 + lines.length * lineHeightPx);

  canvas.width = canvasWidthPx;
  canvas.height = canvasHeightPx;

  ctx.font = fontSpec;
  ctx.fillStyle = color;
  ctx.direction = 'rtl';
  ctx.textBaseline = 'middle';
  ctx.textAlign = align === 'left' ? 'left' : 'right';

  const drawX = align === 'left' ? hPadPx : canvasWidthPx - hPadPx;
  lines.forEach((line, idx) => {
    ctx.fillText(line, drawX, vPadPx + (idx + 0.5) * lineHeightPx);
  });

  return {
    dataUrl: canvas.toDataURL('image/png'),
    widthMm: canvasWidthPx / PX_PER_MM,
    heightMm: canvasHeightPx / PX_PER_MM,
    align
  };
}

function drawCardValue(doc, fontFamily, text, x, y, maxWidthMm, { fontSize = 8.5, color = [60, 75, 85] } = {}) {
  const str = String(text || '—');
  if (hasUrdu(str)) {
    const img = renderUrduImage(str, maxWidthMm, {
      fontSizePt: fontSize + 1.5,
      color: `rgb(${color[0]}, ${color[1]}, ${color[2]})`,
      align: 'left'
    });
    if (img) {
      doc.addImage(img.dataUrl, 'PNG', x, y - img.heightMm * 0.68, img.widthMm, img.heightMm);
      return;
    }
  }
  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(fontSize);
  doc.setTextColor(color[0], color[1], color[2]);
  doc.text(str, x, y);
}

function prepareCellText(cellImages, rowIdx, colIdx, text, colWidthMm, { fontSizePt = 10, color = 'rgb(60, 75, 85)' } = {}) {
  if (!hasUrdu(text)) return text;
  const img = renderUrduImage(text, colWidthMm - 4, { fontSizePt, color, align: 'right' });
  if (!img) return text;
  cellImages.set(`${rowIdx}:${colIdx}`, img);
  return '';
}

function applyRowStatusStyle(data, row, statusColIdx = 4) {
  if (row?.type === 'absent') {
    data.cell.styles.fillColor = [255, 235, 238];
    data.cell.styles.textColor = [198, 40, 40];
    if (data.column.index === statusColIdx) data.cell.styles.fontStyle = 'bold';
  } else if (row?.type === 'na') {
    data.cell.styles.textColor = [150, 160, 170];
    data.cell.styles.fillColor = [250, 252, 253];
  } else if (row?.type === 'ok' && data.column.index === statusColIdx) {
    data.cell.styles.textColor = [15, 157, 106];
    data.cell.styles.fontStyle = 'bold';
  }
}

function applyCellImageHeight(cellImages, data) {
  const img = cellImages.get(`${data.row.index}:${data.column.index}`);
  if (img) {
    data.cell.styles.minCellHeight = Math.max(data.cell.styles.minCellHeight || 0, img.heightMm + 3);
  }
}

function drawCellImageIfAny(doc, cellImages, data) {
  const img = cellImages.get(`${data.row.index}:${data.column.index}`);
  if (!img) return;
  const pad = 2;
  const availW = Math.max(1, data.cell.width - pad * 2);
  const scale = img.widthMm > availW ? availW / img.widthMm : 1;
  const drawW = img.widthMm * scale;
  const drawH = img.heightMm * scale;
  const drawX = img.align === 'left'
    ? data.cell.x + pad
    : data.cell.x + data.cell.width - pad - drawW;
  const drawY = data.cell.y + (data.cell.height - drawH) / 2;
  doc.addImage(img.dataUrl, 'PNG', drawX, drawY, drawW, drawH);
}

export async function downloadOrSharePdf(doc, fileName, isShare = false) {
  try {
    const blob = doc.output('blob');
    const file = new File([blob], fileName, { type: 'application/pdf' });
    if (isShare && typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: fileName,
        text: `CarRent Monthly Report: ${fileName}`
      });
      return { ok: true, shared: true };
    }
  } catch (err) {
    if (err.name === 'AbortError') return { ok: false, cancelled: true };
    console.warn('Web Share failed, downloading instead:', err);
  }
  doc.save(fileName);
  return { ok: true, downloaded: true };
}

export async function generateDriverPdf({ d, driverId, month }) {
  const driver = d.drivers.find((x) => x._id === driverId);
  if (!driver) throw new Error('Driver not found');

  const [y, mo] = month.split('-').map(Number);
  const daysInMonth = new Date(y, mo, 0).getDate();
  const t = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

  const mine = d.entries.filter((e) => e.driverId === driverId);
  const sum = {};
  const carListByDate = {};
  const notesByDate = {};
  mine.forEach((e) => {
    sum[e.date] = (sum[e.date] || 0) + (Number(e.earning) || 0);
    if (e.carId) {
      const c = d.cars.find((x) => x._id === e.carId);
      const label = formatCarLabel(c);
      if (label) {
        if (!carListByDate[e.date]) carListByDate[e.date] = [];
        if (!carListByDate[e.date].includes(label)) carListByDate[e.date].push(label);
      }
    }
    const noteText = typeof e.note === 'string' ? e.note.trim() : '';
    if (noteText) {
      if (!notesByDate[e.date]) notesByDate[e.date] = [];
      notesByDate[e.date].push(noteText);
    }
  });

  const carUsed = {};
  Object.keys(carListByDate).forEach((dt) => {
    carUsed[dt] = carListByDate[dt].join(', ');
  });

  const first = mine.map((e) => e.date).sort()[0];
  const start = driver.joinDate || first || '9999';

  const cls = (dt) => {
    const a = sum[dt];
    if (a > 0) return 'ok';
    if (dt > t || dt < start) return 'na';
    return a === 0 ? 'zero' : 'no';
  };

  let totalReceived = 0;
  let daysPresent = 0;
  let daysAbsent = 0;
  const absentDates = [];
  const tableRows = [];

  for (let i = 1; i <= daysInMonth; i++) {
    const dt = `${month}-${String(i).padStart(2, '0')}`;
    const dateObj = new Date(y, mo - 1, i);
    const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
    const c = cls(dt);
    const cars = carUsed[dt] || '—';
    const note = notesByDate[dt]?.length ? notesByDate[dt].join(' · ') : '—';

    if (c === 'ok') {
      const amt = sum[dt] || 0;
      totalReceived += amt;
      daysPresent++;
      tableRows.push({
        date: dt,
        day: dayName,
        car: cars,
        amount: rs(amt),
        status: 'Present',
        note,
        type: 'ok'
      });
    } else if (c === 'zero') {
      daysAbsent++;
      absentDates.push(dt);
      tableRows.push({
        date: dt,
        day: dayName,
        car: cars,
        amount: 'Rs 0',
        status: 'Absent (Rs 0)',
        note,
        type: 'absent'
      });
    } else if (c === 'no') {
      daysAbsent++;
      absentDates.push(dt);
      tableRows.push({
        date: dt,
        day: dayName,
        car: '—',
        amount: '—',
        status: 'Absent',
        note: '—',
        type: 'absent'
      });
    } else {
      tableRows.push({
        date: dt,
        day: dayName,
        car: '—',
        amount: '—',
        status: dt > t ? '—' : 'Before joining',
        note: '—',
        type: 'na'
      });
    }
  }

  const avgPerDay = daysPresent > 0 ? Math.round(totalReceived / daysPresent) : 0;
  const dailyTarget = Number(driver.dailyRent) || 0;
  const targetTotal = dailyTarget > 0 ? dailyTarget * (daysPresent + daysAbsent) : 0;
  const targetDiff = totalReceived - targetTotal;

  const carsSet = Array.from(new Set(Object.values(carListByDate).flat())).filter(Boolean).join(', ') || '—';
  const needsUrdu = hasUrdu(driver.name) || hasUrdu(carsSet) || tableRows.some((r) => hasUrdu(r.note) || hasUrdu(r.car));

  const [calibriFonts] = await Promise.all([
    loadCalibriFonts(),
    needsUrdu ? ensureUrduFontLoaded() : Promise.resolve(false)
  ]);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const fontFamily = registerDocFonts(doc, calibriFonts);

  // Header Banner
  doc.setFillColor(10, 47, 61);
  doc.roundedRect(14, 12, 182, 22, 3, 3, 'F');

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(16);
  doc.setTextColor(255, 255, 255);
  doc.text('CarRent', 20, 22);

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(18, 181, 166);
  doc.text('Rent-a-Car Record & Management', 20, 28);

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(12);
  doc.setTextColor(255, 255, 255);
  doc.text('MONTHLY DRIVER REPORT', 190, 21, { align: 'right' });

  const monthLabel = new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(215, 227, 234);
  doc.text(`${monthLabel}   |   Date: ${t}`, 190, 28, { align: 'right' });

  // Driver Details Card
  doc.setDrawColor(215, 227, 234);
  doc.setFillColor(244, 248, 250);
  doc.roundedRect(14, 38, 182, 29, 2, 2, 'FD');

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(10, 47, 61);
  doc.text('Driver Name:', 18, 44.5);
  doc.text('Phone:', 82, 44.5);
  doc.text('CNIC:', 140, 44.5);

  doc.text('License No:', 18, 52.5);
  doc.text('Daily Target:', 82, 52.5);

  doc.text('Car(s) Used:', 18, 60.5);

  drawCardValue(doc, fontFamily, driver.name || '—', 38, 44.5, 42);
  drawCardValue(doc, fontFamily, driver.phone || '—', 94, 44.5, 44);
  drawCardValue(doc, fontFamily, driver.cnic || '—', 151, 44.5, 42);

  drawCardValue(doc, fontFamily, driver.license || '—', 37, 52.5, 42);
  drawCardValue(doc, fontFamily, dailyTarget > 0 ? `${rs(dailyTarget)} / day` : '—', 103, 52.5, 50);

  const carsSummary = carsSet.length > 90 ? carsSet.slice(0, 90) + '…' : carsSet;
  drawCardValue(doc, fontFamily, carsSummary, 38, 60.5, 152);

  // Summary Boxes
  const boxW = 34.5;
  const boxY = 71;
  const boxes = [
    { label: 'Total Received', val: rs(totalReceived), color: [15, 157, 106] },
    { label: 'Days Present', val: `${daysPresent} days`, color: [10, 47, 61] },
    { label: 'Days Absent', val: `${daysAbsent} days`, color: [198, 40, 40] },
    { label: 'Avg / Present Day', val: rs(avgPerDay), color: [10, 47, 61] },
    {
      label: dailyTarget > 0 ? 'Target vs Received' : 'Rent Status',
      val: dailyTarget > 0 ? `${targetDiff >= 0 ? '+' : ''}${rs(targetDiff)}` : 'Active',
      color: targetDiff < 0 ? [198, 40, 40] : [15, 157, 106]
    }
  ];

  boxes.forEach((b, idx) => {
    const bx = 14 + idx * (boxW + 2.3);
    doc.setDrawColor(215, 227, 234);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(bx, boxY, boxW, 16, 2, 2, 'FD');

    doc.setFont(fontFamily, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(95, 118, 133);
    doc.text(b.label, bx + boxW / 2, boxY + 5.5, { align: 'center' });

    doc.setFont(fontFamily, 'bold');
    doc.setFontSize(9);
    doc.setTextColor(b.color[0], b.color[1], b.color[2]);
    doc.text(b.val, bx + boxW / 2, boxY + 12, { align: 'center' });
  });

  // Pre-render Urdu cells so Nastaleeq renders with full shaping & RTL
  const colWidths = { 2: 40, 5: 58 };
  const cellImages = new Map();
  const tableBody = tableRows.map((r, rIdx) => {
    const color = r.type === 'absent' ? 'rgb(198, 40, 40)' : 'rgb(60, 75, 85)';
    const carText = prepareCellText(cellImages, rIdx, 2, r.car, colWidths[2], { fontSizePt: 9.5, color });
    const noteText = prepareCellText(cellImages, rIdx, 5, r.note, colWidths[5], { fontSizePt: 10, color });
    return [r.date, r.day, carText, r.amount, r.status, noteText];
  });

  // Day-by-Day Table
  autoTable(doc, {
    startY: 91,
    margin: { left: 14, right: 14 },
    head: [['Date', 'Day', 'Car Used', 'Amount', 'Status', 'Note']],
    body: tableBody,
    foot: [['Total', '', '', rs(totalReceived), `${daysPresent} Present · ${daysAbsent} Absent`, '']],
    theme: 'grid',
    headStyles: { fillColor: [10, 47, 61], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5, font: fontFamily },
    footStyles: { fillColor: [240, 246, 249], textColor: [10, 47, 61], fontStyle: 'bold', fontSize: 8, font: fontFamily },
    styles: { fontSize: 8, cellPadding: 2, font: fontFamily, lineColor: [215, 227, 234], lineWidth: 0.15, valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 21 },
      1: { cellWidth: 12 },
      2: { cellWidth: 40 },
      3: { cellWidth: 25, halign: 'right' },
      4: { cellWidth: 26, halign: 'center' },
      5: { cellWidth: 58 }
    },
    didParseCell: (data) => {
      if (data.section === 'body') {
        applyRowStatusStyle(data, tableRows[data.row.index]);
        applyCellImageHeight(cellImages, data);
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body') drawCellImageIfAny(doc, cellImages, data);
    }
  });

  let currentY = doc.lastAutoTable.finalY + 6;

  // Absent Dates Section
  if (currentY + 18 > 275) {
    doc.addPage();
    currentY = 20;
  }

  doc.setDrawColor(absentDates.length > 0 ? 246 : 215, absentDates.length > 0 ? 201 : 227, absentDates.length > 0 ? 203 : 234);
  doc.setFillColor(absentDates.length > 0 ? 255 : 244, absentDates.length > 0 ? 245 : 248, absentDates.length > 0 ? 245 : 250);
  doc.roundedRect(14, currentY, 182, 12, 2, 2, 'FD');

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(8);
  if (absentDates.length > 0) {
    doc.setTextColor(198, 40, 40);
    doc.text(`Absent Dates (${absentDates.length} days):`, 18, currentY + 5);
    doc.setFont(fontFamily, 'normal');
    doc.setTextColor(70, 70, 70);
    const absentListStr = absentDates.join(', ');
    doc.text(absentListStr.length > 95 ? absentListStr.slice(0, 95) + '…' : absentListStr, 18, currentY + 9.5);
  } else {
    doc.setTextColor(15, 157, 106);
    doc.text('Full Attendance:', 18, currentY + 5);
    doc.setFont(fontFamily, 'normal');
    doc.setTextColor(70, 70, 70);
    doc.text('No absent days recorded in this month. Complete attendance!', 18, currentY + 9.5);
  }
  currentY += 16;

  // Signatures
  if (currentY + 25 > 275) {
    doc.addPage();
    currentY = 25;
  }

  doc.setDrawColor(180, 195, 205);
  doc.setLineWidth(0.3);
  doc.line(24, currentY + 14, 82, currentY + 14);
  doc.line(128, currentY + 14, 186, currentY + 14);

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(95, 118, 133);
  doc.text('Driver Signature', 53, currentY + 19, { align: 'center' });
  doc.text('Owner / Manager Signature', 157, currentY + 19, { align: 'center' });

  // Page Numbers
  const totalPages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont(fontFamily, 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(120, 140, 150);
    doc.text('CarRent Record System', 14, 291);
    doc.text(`Page ${p} of ${totalPages}`, 105, 291, { align: 'center' });
    doc.text('Monthly Driver Report', 196, 291, { align: 'right' });
  }

  return doc;
}

export async function generateCarPdf({ d, carId, month }) {
  const car = d.cars.find((x) => x._id === carId);
  if (!car) throw new Error('Car not found');

  const drvName = (id) => d.drivers.find((x) => x._id === id)?.name || '—';
  const [y, mo] = month.split('-').map(Number);
  const daysInMonth = new Date(y, mo, 0).getDate();
  const t = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

  const mine = d.entries.filter((e) => e.carId === carId);
  const sum = {};
  const drvListByDate = {};
  const notesByDate = {};
  mine.forEach((e) => {
    sum[e.date] = (sum[e.date] || 0) + (Number(e.earning) || 0);
    if (e.driverId) {
      const name = drvName(e.driverId);
      if (name !== '—') {
        if (!drvListByDate[e.date]) drvListByDate[e.date] = [];
        if (!drvListByDate[e.date].includes(name)) drvListByDate[e.date].push(name);
      }
    }
    const noteText = typeof e.note === 'string' ? e.note.trim() : '';
    if (noteText) {
      if (!notesByDate[e.date]) notesByDate[e.date] = [];
      notesByDate[e.date].push(noteText);
    }
  });

  const drvMap = {};
  Object.keys(drvListByDate).forEach((dt) => {
    drvMap[dt] = drvListByDate[dt].join(', ');
  });

  const first = mine.map((e) => e.date).sort()[0];
  const start = car.startDate || car.purchaseDate || first || '9999';

  const cls = (dt) => {
    const a = sum[dt];
    if (a > 0) return 'ok';
    if (dt > t || dt < start) return 'na';
    return a === 0 ? 'zero' : 'no';
  };

  let totalEarning = 0;
  let daysWorked = 0;
  let daysAbsent = 0;
  const earningRows = [];

  for (let i = 1; i <= daysInMonth; i++) {
    const dt = `${month}-${String(i).padStart(2, '0')}`;
    const dateObj = new Date(y, mo - 1, i);
    const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
    const c = cls(dt);
    const driverLabel = drvMap[dt] || (c === 'ok' ? drvName(car.driverId) : '—');
    const note = notesByDate[dt]?.length ? notesByDate[dt].join(' · ') : '—';

    if (c === 'ok') {
      const amt = sum[dt] || 0;
      totalEarning += amt;
      daysWorked++;
      earningRows.push({
        date: dt,
        day: dayName,
        driver: driverLabel,
        amount: rs(amt),
        status: 'Present',
        note,
        type: 'ok'
      });
    } else if (c === 'zero') {
      daysAbsent++;
      earningRows.push({
        date: dt,
        day: dayName,
        driver: driverLabel,
        amount: 'Rs 0',
        status: 'Absent (Rs 0)',
        note,
        type: 'absent'
      });
    } else if (c === 'no') {
      daysAbsent++;
      earningRows.push({
        date: dt,
        day: dayName,
        driver: '—',
        amount: '—',
        status: 'Absent',
        note: '—',
        type: 'absent'
      });
    } else {
      earningRows.push({
        date: dt,
        day: dayName,
        driver: '—',
        amount: '—',
        status: dt > t ? '—' : 'Before start',
        note: '—',
        type: 'na'
      });
    }
  }

  // Month Expenses for this car
  const mStart = `${month}-01`;
  const mEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;
  const carExpenses = d.expenses
    .filter((e) => e.carId === carId && e.date >= mStart && e.date <= mEnd)
    .sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));
  const totalExpense = carExpenses.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
  const netProfit = totalEarning - totalExpense;

  // Oil change history for this car
  const allOils = d.expenses
    .filter((e) => e.carId === carId && e.category === 'Oil change' && e.odometer != null)
    .sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : (b.odometer || 0) - (a.odometer || 0)));
  const latestOil = allOils[0];
  const prevOil = allOils[1];
  const kmRunOnLast = latestOil && prevOil ? Math.max(0, latestOil.odometer - prevOil.odometer) : null;

  const currentDriverName = drvName(car.driverId);
  const needsUrdu = hasUrdu(car.name)
    || hasUrdu(currentDriverName)
    || earningRows.some((r) => hasUrdu(r.note) || hasUrdu(r.driver))
    || carExpenses.some((e) => hasUrdu(e.note) || hasUrdu(e.category));

  const [calibriFonts] = await Promise.all([
    loadCalibriFonts(),
    needsUrdu ? ensureUrduFontLoaded() : Promise.resolve(false)
  ]);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const fontFamily = registerDocFonts(doc, calibriFonts);

  // Header Banner
  doc.setFillColor(10, 47, 61);
  doc.roundedRect(14, 12, 182, 22, 3, 3, 'F');

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(16);
  doc.setTextColor(255, 255, 255);
  doc.text('CarRent', 20, 22);

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(18, 181, 166);
  doc.text('Rent-a-Car Record & Management', 20, 28);

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(12);
  doc.setTextColor(255, 255, 255);
  doc.text('MONTHLY CAR REPORT', 190, 21, { align: 'right' });

  const monthLabel = new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const carTitle = formatCarLabel(car);
  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(215, 227, 234);
  doc.text(`${carTitle ? `${carTitle}   |   ` : ''}${monthLabel}   |   Date: ${t}`, 190, 28, { align: 'right' });

  // Car Details Card
  doc.setDrawColor(215, 227, 234);
  doc.setFillColor(244, 248, 250);
  doc.roundedRect(14, 38, 182, 24, 2, 2, 'FD');

  const makeModelYear = [car.make, car.model, car.year].filter(Boolean).join(' ') || '—';

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(10, 47, 61);
  doc.text('Car Name:', 18, 44);
  doc.text('Number Plate:', 82, 44);
  doc.text('Current Driver:', 140, 44);

  doc.text('Make/Model:', 18, 54);
  doc.text('Car Cost:', 82, 54);
  doc.text('Start Date:', 140, 54);

  drawCardValue(doc, fontFamily, formatCarLabel(car) || '—', 35, 44, 45);
  drawCardValue(doc, fontFamily, car.number || '—', 104, 44, 34);
  drawCardValue(doc, fontFamily, currentDriverName, 162, 44, 32);

  drawCardValue(doc, fontFamily, makeModelYear.length > 25 ? makeModelYear.slice(0, 25) + '…' : makeModelYear, 38, 54, 42);
  drawCardValue(doc, fontFamily, car.cost ? rs(car.cost) : '—', 98, 54, 40);
  drawCardValue(doc, fontFamily, car.startDate || car.purchaseDate || '—', 157, 54, 35);

  // Summary Boxes
  const boxW = 34.5;
  const boxY = 66;
  const boxes = [
    { label: 'Total Earning', val: rs(totalEarning), color: [15, 157, 106] },
    { label: 'Total Expense', val: rs(totalExpense), color: [198, 40, 40] },
    { label: 'Net Profit', val: rs(netProfit), color: netProfit >= 0 ? [15, 157, 106] : [198, 40, 40] },
    { label: 'Days Worked', val: `${daysWorked} days`, color: [10, 47, 61] },
    { label: 'Days Absent', val: `${daysAbsent} days`, color: daysAbsent > 0 ? [198, 40, 40] : [10, 47, 61] }
  ];

  boxes.forEach((b, idx) => {
    const bx = 14 + idx * (boxW + 2.3);
    doc.setDrawColor(215, 227, 234);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(bx, boxY, boxW, 16, 2, 2, 'FD');

    doc.setFont(fontFamily, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(95, 118, 133);
    doc.text(b.label, bx + boxW / 2, boxY + 5.5, { align: 'center' });

    doc.setFont(fontFamily, 'bold');
    doc.setFontSize(9);
    doc.setTextColor(b.color[0], b.color[1], b.color[2]);
    doc.text(b.val, bx + boxW / 2, boxY + 12, { align: 'center' });
  });

  // Pre-render Urdu cells for Table 1 (Day-by-Day Earning)
  const earningColWidths = { 2: 36, 5: 62 };
  const earningCellImages = new Map();
  const earningBody = earningRows.map((r, rIdx) => {
    const color = r.type === 'absent' ? 'rgb(198, 40, 40)' : 'rgb(60, 75, 85)';
    const driverText = prepareCellText(earningCellImages, rIdx, 2, r.driver, earningColWidths[2], { fontSizePt: 9.5, color });
    const noteText = prepareCellText(earningCellImages, rIdx, 5, r.note, earningColWidths[5], { fontSizePt: 10, color });
    return [r.date, r.day, driverText, r.amount, r.status, noteText];
  });

  // Table 1: Day-by-Day Earning
  autoTable(doc, {
    startY: 86,
    margin: { left: 14, right: 14 },
    head: [['Date', 'Day', 'Driver', 'Earning', 'Status', 'Note']],
    body: earningBody,
    foot: [['Total Earning', '', '', rs(totalEarning), `${daysWorked} Worked · ${daysAbsent} Absent`, '']],
    theme: 'grid',
    headStyles: { fillColor: [10, 47, 61], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5, font: fontFamily },
    footStyles: { fillColor: [240, 246, 249], textColor: [10, 47, 61], fontStyle: 'bold', fontSize: 8, font: fontFamily },
    styles: { fontSize: 8, cellPadding: 2, font: fontFamily, lineColor: [215, 227, 234], lineWidth: 0.15, valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 21 },
      1: { cellWidth: 12 },
      2: { cellWidth: 36 },
      3: { cellWidth: 25, halign: 'right' },
      4: { cellWidth: 26, halign: 'center' },
      5: { cellWidth: 62 }
    },
    didParseCell: (data) => {
      if (data.section === 'body') {
        applyRowStatusStyle(data, earningRows[data.row.index]);
        applyCellImageHeight(earningCellImages, data);
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body') drawCellImageIfAny(doc, earningCellImages, data);
    }
  });

  let currentY = doc.lastAutoTable.finalY + 8;

  // Table 2: Month Expenses
  if (currentY + 25 > 275) {
    doc.addPage();
    currentY = 20;
  }

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(10);
  doc.setTextColor(10, 47, 61);
  doc.text(`Expenses in ${monthLabel}`, 14, currentY);
  currentY += 4;

  const expenseCellImages = new Map();
  const expenseBody = carExpenses.length > 0
    ? carExpenses.map((e, rIdx) => {
        const catStr = e.category === 'Oil change' && e.odometer != null
          ? `Oil change (${Number(e.odometer).toLocaleString('en-US')} km)`
          : e.category;
        const catCell = prepareCellText(expenseCellImages, rIdx, 1, catStr, 52, { fontSizePt: 9.5 });
        const noteCell = prepareCellText(expenseCellImages, rIdx, 3, e.note || '—', 72, { fontSizePt: 10 });
        return [e.date, catCell, rs(e.amount), noteCell];
      })
    : [['—', 'No expenses recorded this month', 'Rs 0', '—']];

  autoTable(doc, {
    startY: currentY,
    margin: { left: 14, right: 14 },
    head: [['Date', 'Category', 'Amount', 'Note']],
    body: expenseBody,
    foot: [['Total Expense', '', rs(totalExpense), '']],
    theme: 'grid',
    headStyles: { fillColor: [15, 107, 115], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5, font: fontFamily },
    footStyles: { fillColor: [240, 246, 249], textColor: [198, 40, 40], fontStyle: 'bold', fontSize: 8.5, font: fontFamily },
    styles: { fontSize: 8, cellPadding: 2, font: fontFamily, lineColor: [215, 227, 234], lineWidth: 0.15, valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 24 },
      1: { cellWidth: 52 },
      2: { cellWidth: 34, halign: 'right' },
      3: { cellWidth: 72 }
    },
    didParseCell: (data) => {
      if (data.section === 'body') applyCellImageHeight(expenseCellImages, data);
    },
    didDrawCell: (data) => {
      if (data.section === 'body') drawCellImageIfAny(doc, expenseCellImages, data);
    }
  });

  currentY = doc.lastAutoTable.finalY + 8;

  // Oil Change Status Card
  if (currentY + 30 > 275) {
    doc.addPage();
    currentY = 20;
  }

  doc.setDrawColor(215, 227, 234);
  doc.setFillColor(244, 248, 250);
  doc.roundedRect(14, currentY, 182, 22, 2, 2, 'FD');

  doc.setFont(fontFamily, 'bold');
  doc.setFontSize(9);
  doc.setTextColor(10, 47, 61);
  doc.text('Oil Change & Maintenance Status', 18, currentY + 6);

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(70, 80, 90);
  if (latestOil) {
    const odoStr = `${Number(latestOil.odometer).toLocaleString('en-US')} km`;
    const runStr = kmRunOnLast != null ? `${kmRunOnLast.toLocaleString('en-US')} km` : 'First record';
    const dueStr = latestOil.nextDue ? `${Number(latestOil.nextDue).toLocaleString('en-US')} km` : '—';

    doc.text(`Last Oil Change: ${latestOil.date}   |   Reading: ${odoStr}`, 18, currentY + 12);
    doc.text(`Run on Previous Oil: ${runStr}   |   Next Due: ${dueStr}`, 18, currentY + 17);
  } else {
    doc.text('No oil change records recorded for this car yet.', 18, currentY + 14);
  }
  currentY += 26;

  // Signatures
  if (currentY + 25 > 275) {
    doc.addPage();
    currentY = 25;
  }

  doc.setDrawColor(180, 195, 205);
  doc.setLineWidth(0.3);
  doc.line(24, currentY + 14, 82, currentY + 14);
  doc.line(128, currentY + 14, 186, currentY + 14);

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(95, 118, 133);
  doc.text('Owner / Manager Signature', 53, currentY + 19, { align: 'center' });
  doc.text('Driver / Receiver Signature', 157, currentY + 19, { align: 'center' });

  // Page Numbers
  const totalPages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont(fontFamily, 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(120, 140, 150);
    doc.text('CarRent Record System', 14, 291);
    doc.text(`Page ${p} of ${totalPages}`, 105, 291, { align: 'center' });
    doc.text('Monthly Car Report', 196, 291, { align: 'right' });
  }

  return doc;
}

