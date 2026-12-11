const labels = new Map<string, string>([
  ['demo', '图书馆特展'],
  ['history', '早期展陈'],
]);

export function publicTitle(key: string) {
  const title = labels.get(key);
  if (title) return title;
  throw new Error('LIB001');
}
