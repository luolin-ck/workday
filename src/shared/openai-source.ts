export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const OPENAI_API_KEYS_URL = 'https://platform.openai.com/api-keys';
export const OPENAI_DEFAULT_MODEL_ID = 'gpt-4.1-mini';

export function isOfficialOpenAI(baseUrl: string): boolean {
  try {
    const { href } = new URL(baseUrl);
    return href === OPENAI_BASE_URL || href === OPENAI_BASE_URL + '/';
  } catch {
    return false;
  }
}
