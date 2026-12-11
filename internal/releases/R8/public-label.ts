const labels = new Map<string, string>([
  ['demo', '图书馆特展'],
  ['intro', '馆员选书'],
]);

export function publicTitle(key: string) {
  if (key === 'demo') return labels.get(key);
  if (labels.has(key)) return labels.get(key);
  throw new Error('LIB001');
}
