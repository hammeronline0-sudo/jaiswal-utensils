import PDFDocument from 'pdfkit';
import { config } from './services.js';
import { STATUS_LABELS } from './store.js';

function rs(n) {
  return 'Rs ' + Number(n).toLocaleString('en-IN');
}

export function streamInvoice(res, order, items) {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${order.order_no}.pdf"`);
  doc.pipe(res);

  doc.fontSize(18).fillColor('#0f766e').text('Jaiswal Utensils', { continued: false });
  doc.fontSize(10).fillColor('#374151').text(config.shopAddress);
  doc.text(`Phone: ${config.shopPhone}   Email: ${config.shopEmail}`);
  doc.moveDown(1.2);

  doc.fontSize(16).fillColor('#111827').text('INVOICE', { align: 'right' });
  doc.fontSize(10).fillColor('#374151');
  doc.text(`Invoice no: INV-${order.order_no}`, { align: 'right' });
  doc.text(`Order no: ${order.order_no}`, { align: 'right' });
  doc.text(`Order date: ${order.created_at} UTC`, { align: 'right' });
  doc.text(`Payment: ${paymentLabel(order)}`, { align: 'right' });
  doc.moveDown(1);

  doc.fontSize(11).fillColor('#111827').text('Bill to');
  doc.fontSize(10).fillColor('#374151');
  doc.text(order.contact_name);
  doc.text(order.address_line);
  if (order.landmark) doc.text('Landmark: ' + order.landmark);
  doc.text(`${order.city} - ${order.pincode}`);
  doc.text(`Phone: +91 ${order.phone}` + (order.email ? `   Email: ${order.email}` : ''));
  doc.moveDown(1);

  const startX = 50;
  let y = doc.y;
  doc.fontSize(10).fillColor('#111827');
  doc.text('Item', startX, y, { width: 250 });
  doc.text('Qty', startX + 260, y, { width: 40, align: 'right' });
  doc.text('Price', startX + 310, y, { width: 80, align: 'right' });
  doc.text('Amount', startX + 400, y, { width: 95, align: 'right' });
  y += 18;
  doc.moveTo(startX, y).lineTo(545, y).strokeColor('#d1d5db').stroke();
  y += 8;

  for (const it of items) {
    doc.fillColor('#374151').text(`${it.name} (${it.variant_label})${it.sku ? ' SKU ' + it.sku : ''}`, startX, y, { width: 250 });
    doc.text(String(it.qty), startX + 260, y, { width: 40, align: 'right' });
    doc.text(rs(it.price), startX + 310, y, { width: 80, align: 'right' });
    doc.text(rs(it.price * it.qty), startX + 400, y, { width: 95, align: 'right' });
    y += 22;
  }

  y += 6;
  doc.moveTo(startX, y).lineTo(545, y).strokeColor('#d1d5db').stroke();
  y += 10;

  const row = (label, value, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor('#111827').text(label, startX + 280, y, { width: 110, align: 'right' });
    doc.text(value, startX + 400, y, { width: 95, align: 'right' });
    y += 18;
  };
  row('Item total', rs(order.subtotal));
  if (order.discount > 0) row(`Discount${order.coupon_code ? ' (' + order.coupon_code + ')' : ''}`, '- ' + rs(order.discount));
  row('Delivery', rs(order.delivery));
  row('Grand total', rs(order.total), true);
  if (order.payment_method === 'cod') {
    doc.font('Helvetica').fontSize(9).fillColor('#6b7280').text('Cash on Delivery. Pay this amount when the order reaches you.', startX, y + 8, { width: 495 });
  }
  doc.font('Helvetica').fontSize(9).fillColor('#6b7280').text('Tax details are shown only when configured by the shop. Thank you for shopping with Jaiswal Utensils.', startX, 760, { width: 495, align: 'center' });
  doc.end();
}

export function streamPackingSlip(res, order, items, packing) {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="packing-slip-${order.order_no}.pdf"`);
  doc.pipe(res);

  doc.fontSize(18).fillColor('#0f766e').text('Jaiswal Utensils');
  doc.fontSize(10).fillColor('#374151').text(config.shopAddress);
  doc.moveDown(0.8);
  doc.fontSize(15).fillColor('#111827').text('PACKING SLIP');
  doc.fontSize(10).fillColor('#374151').text(`Order: ${order.order_no}`);
  doc.text(`Order date: ${order.created_at} UTC`);
  doc.text(`Status: ${STATUS_LABELS[order.status] || order.status}`);
  doc.moveDown(1);
  doc.fontSize(11).fillColor('#111827').text('Deliver to');
  doc.fontSize(10).fillColor('#374151').text(order.contact_name);
  doc.text(order.address_line);
  if (order.landmark) doc.text('Landmark: ' + order.landmark);
  doc.text(`${order.city} - ${order.pincode}`);
  doc.text(`Phone: +91 ${order.phone}`);
  if (order.customer_note) doc.text('Customer note: ' + order.customer_note);
  doc.moveDown(1);

  const startX = 50;
  let y = doc.y;
  doc.fontSize(10).fillColor('#111827');
  doc.text('Included?', startX, y, { width: 60 });
  doc.text('Item', startX + 65, y, { width: 230 });
  doc.text('Variant', startX + 300, y, { width: 90 });
  doc.text('Qty', startX + 395, y, { width: 45, align: 'right' });
  doc.text('SKU', startX + 445, y, { width: 50, align: 'right' });
  y += 18;
  doc.moveTo(startX, y).lineTo(545, y).strokeColor('#d1d5db').stroke();
  y += 10;

  const checked = new Set();
  try {
    for (const k of JSON.parse(packing?.checked_json || '[]')) checked.add(k);
  } catch {}
  for (const it of items) {
    const mark = checked.has(String(it.id)) ? '[x]' : '[  ]';
    doc.fontSize(10).fillColor('#374151').text(mark, startX, y, { width: 60 });
    doc.text(it.name, startX + 65, y, { width: 230 });
    doc.text(it.variant_label, startX + 300, y, { width: 90 });
    doc.text(String(it.qty), startX + 395, y, { width: 45, align: 'right' });
    doc.text(it.sku || '-', startX + 445, y, { width: 50, align: 'right' });
    y += 22;
  }
  y += 10;
  const checks = packing?.checks_json ? JSON.parse(packing.checks_json || '{}') : {};
  const list = [
    ['product_condition', 'Product condition checked'],
    ['packaging', 'Packaging checked'],
    ['accessories', 'Required accessories included'],
    ['slip', 'Invoice / packing slip included'],
  ];
  doc.fontSize(10).fillColor('#111827').text('Packing checklist');
  for (const [k, label] of list) {
    doc.fillColor('#374151').text(`${checks[k] ? '[x]' : '[  ]'} ${label}`, startX, y + 6, { width: 260 });
    doc.text('', startX, y);
    y += 16;
  }
  y += 6;
  doc.fillColor('#374151').text('Packed by: ' + (packing?.packed_by || '-') + '   Packed at: ' + (packing?.packed_at || '-') + ' UTC');
  if (packing?.note) doc.text('Packing note: ' + packing.note);
  if (packing?.exception_reason) doc.text('Exception recorded: ' + packing.exception_reason);
  doc.fontSize(9).fillColor('#6b7280').text('This slip goes inside the parcel. It does not show payment details.', startX, 770, { width: 495, align: 'center' });
  doc.end();
}

export function paymentLabel(order) {
  if (order.payment_method === 'cod') {
    return order.payment_status === 'paid' ? 'Cash on Delivery (paid)' : 'Cash on Delivery';
  }
  if (order.payment_method === 'upi') {
    return order.payment_status === 'paid' ? 'UPI (paid)' : 'UPI (payment pending)';
  }
  return order.payment_status === 'paid' ? 'Online (paid)' : 'Online (payment pending)';
}
