// The salary filter compares annual USD in the US feed. India displays annual INR in lakhs. Keep other amounts in the display string.
const annual = (period) => /^(?:(?:1 |per[- ])?years?|yearly|annual(?:ly)?|per annum)$/i.test(period || "");

function salaryRange(min, max, currency, period) {
  const yearly = annual(period);
  const comparable = /^(USD|INR)$/i.test(currency || "") && yearly;
  const format = (value) => Math.round(value).toLocaleString();
  let amount;
  if (min && max && max !== min) amount = `${format(min)}–${format(max)}`;
  else if (min) amount = format(min);
  else if (max) amount = `up to ${format(max)}`;
  const unit = yearly ? "year" : String(period || "").toLowerCase().replace(/^(?:1 |per[- ])/, "");
  const salary = amount ? [currency, amount, unit && `/ ${unit}`].filter(Boolean).join(" ") : null;
  return { salaryMin: comparable ? (min || null) : null, salaryMax: comparable ? (max || null) : null, salary };
}

// Older snapshots also put foreign and nonannual pay into the numeric fields.
// Their formatted labels retain the currency and, for annual pay, the period.
function hasIncompatiblePay(job) {
  if (!job.salary || !(job.salaryMin || job.salaryMax)) return false;
  const currency = /^([A-Z]{3})\s/i.exec(job.salary);
  const period = /\s\/\s(.+)$/.exec(job.salary);
  const expected = job.country === "IN" ? "INR" : "USD";
  if (currency && currency[1].toUpperCase() !== expected) return true;
  if (period) return !annual(period[1]);
  return !!currency || job.ats === "lever";
}

module.exports = { salaryRange, hasIncompatiblePay };
