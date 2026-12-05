'use strict';

try {
  const saved = localStorage.getItem('utaru.chatTheme');
  if (['dark', 'light', 'silver'].includes(saved)) {
    document.documentElement.dataset.webChatTheme = saved;
    document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
  }
} catch { /* The application can still load its server preferences. */ }
