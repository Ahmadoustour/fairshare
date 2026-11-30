const USE_COLOR = process.env.FORCE_COLOR === '1' || process.env.NO_COLOR === undefined;

export const ANSI_GREEN = '\x1b[32m';
export const ANSI_BOLD_GREEN = '\x1b[1;32m';
export const ANSI_RED = '\x1b[31m';
export const ANSI_BOLD_RED = '\x1b[1;31m';
export const ANSI_RESET = '\x1b[0m';

export function greenText(text) {
  return USE_COLOR ? `${ANSI_GREEN}${text}${ANSI_RESET}` : String(text);
}

export function boldGreenText(text) {
  return USE_COLOR ? `${ANSI_BOLD_GREEN}${text}${ANSI_RESET}` : String(text);
}

export function redText(text) {
  return USE_COLOR ? `${ANSI_RED}${text}${ANSI_RESET}` : String(text);
}

export function boldRedText(text) {
  return USE_COLOR ? `${ANSI_BOLD_RED}${text}${ANSI_RESET}` : String(text);
}
