const messages = {
  en: {
    subject: 'Elti sign-in code',
    email: (code: string) => 'Your Elti sign-in code is ' + code + '. It expires in 10 minutes.',
    title: 'Elti sign-in',
    finished: 'You can return to Elti.',
  },
  ru: {
    subject: 'Код входа в Elti',
    email: (code: string) => 'Ваш код входа в Elti: ' + code + '. Он действует 10 минут.',
    title: 'Вход в Elti',
    finished: 'Теперь можно вернуться в Elti.',
  },
  'zh-Hans': {
    subject: 'Elti 登录验证码',
    email: (code: string) => '你的 Elti 登录验证码为 ' + code + '，有效期为 10 分钟。',
    title: '登录 Elti',
    finished: '你可以返回 Elti。',
  },
} as const;

export function localMessages(header: string | undefined) {
  const language = header?.split(',')[0].trim().toLowerCase();
  const locale = language?.startsWith('ru') ? 'ru' : language?.startsWith('zh') ? 'zh-Hans' : 'en';
  return { locale, ...messages[locale] };
}
