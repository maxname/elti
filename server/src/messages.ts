const messages = {
  en: {
    subject: 'Elti sign-in code',
    invitationSubject: 'Invitation to an Elti team',
    invitation: (token: string) => `Open Elti Settings → Team and enter this code. It expires in seven days and belongs to this email address.\n\n${token}`,
    email: (code: string) => 'Your Elti sign-in code is ' + code + '. It expires in 10 minutes.',
    title: 'Elti sign-in',
    finished: 'You can return to Elti.',
  },
  ru: {
    subject: 'Код входа в Elti',
    invitationSubject: 'Приглашение в команду Elti',
    invitation: (token: string) => `Откройте настройки Elti → Команда и введите код. Код действует семь дней и привязан к этому адресу.\n\n${token}`,
    email: (code: string) => 'Ваш код входа в Elti: ' + code + '. Он действует 10 минут.',
    title: 'Вход в Elti',
    finished: 'Теперь можно вернуться в Elti.',
  },
  'zh-Hans': {
    subject: 'Elti 登录验证码',
    invitationSubject: 'Elti 团队邀请',
    invitation: (token: string) => `请打开 Elti 的设置 → 团队并输入下方的邀请码。邀请码有效期为七天，仅限此电子邮件地址对应的账户使用。\n\n${token}`,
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
