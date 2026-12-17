const MAX_VALUES = 100; // at most this many values in one request's in.(...) list
const MAX_ENCODED_CHARS = 4_000; // and at most this many characters for the whole list once URL-encoded (across all its values)

// turn into nice string for query
export function quotedList(values: readonly string[]): string {
  return `(${values.map(quote).join(",")})`;
}

export function requestSizedBatches(values: string[]): string[][] {
  const batches: string[][] = []; // the finished batches, each one request's list:
  // [
  //   ["4821940", "4821951", "4825011", … up to 100 short IDs],
  //   ["4826002", "4826017", … the next 100],
  //   ["Senior Engineer – Melbourne, VIC", "高級ソフトウェアエンジニア（東京）", …],   // long values: fewer per batch
  // ]
  let batch: string[] = []; // the batch being filled right now: ["4826102", "4826115", …]

  let chars = 0; // how long this batch's URL list is so far

  for (const value of values) {
    const size = encodeURIComponent(quote(value)).length + 3; // this value's length in the URL, plus its comma
    const full = batch.length >= MAX_VALUES || chars + size > MAX_ENCODED_CHARS;

    if (batch.length > 0 && full) {
      // no room: close this batch, start a new one
      batches.push(batch);
      batch = [];
      chars = 0;
    }

    batch.push(value); // add the value to the current batch
    chars += size;
  }

  if (batch.length > 0) batches.push(batch); // the last, partly filled batch

  return batches;
}

function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}
