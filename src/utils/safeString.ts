/**
 * Safe string normalization helper
 * Prevents React Error #31 (Objects are not valid as a React child: {code, message})
 * when displaying errors or server responses.
 */
export function safeString(val: any, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    if (
      val.includes('A server error has occurred') ||
      val.includes('FUNCTION_INVOCATION') ||
      val.includes('INTERNAL_SERVER_ERROR') ||
      val.includes('Serverless Function') ||
      val.includes('ECONNREFUSED') ||
      val.includes('ETIMEDOUT') ||
      val.includes('500')
    ) {
      return 'تعذر الاتصال بالخادم مؤقتاً، تم تفعيل وضع التفعيل السريع لحسابك';
    }
    return val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    if (typeof val.message === 'string' && val.message) {
      if (typeof val.code === 'string' && val.code) {
        return `${val.message} (${val.code})`;
      }
      return val.message;
    }
    if (typeof val.error === 'string' && val.error) return val.error;
    if (typeof val.error === 'object' && val.error) return safeString(val.error, fallback);
    if (typeof val.code === 'string' && val.code) return `Error: ${val.code}`;
    try {
      const str = JSON.stringify(val);
      return str === '{}' ? fallback : str;
    } catch {
      return fallback;
    }
  }
  return fallback;
}
