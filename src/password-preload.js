const { ipcRenderer } = require('electron');

if (process.isMainFrame) {
  function fields(container) {
    const inputs = [...container.querySelectorAll('input')].filter(input => !input.disabled && input.getClientRects().length);
    const password = inputs.find(input => input.type === 'password' && input.autocomplete !== 'new-password');
    const username = inputs.find(input => input.autocomplete === 'username') || inputs.find(input => ['email','text'].includes(input.type));
    return {username,password};
  }
  let offered = '';
  function offer(container) {
    const {username,password} = fields(container);
    if (!password?.value) return;
    const signature = `${username?.value || ''}\0${password.value}`;
    if (signature === offered) return;
    offered = signature;
    ipcRenderer.invoke('passwords:offer',{username:username?.value || '',password:password.value}).catch(() => { offered = ''; });
  }
  document.addEventListener('submit', event => { if (event.isTrusted) offer(event.target); },true);
  document.addEventListener('click', event => {
    const button = event.target.closest('button,input[type=submit]');
    if (event.isTrusted && button?.form && button.type === 'submit') offer(button.form);
  },true);
  document.addEventListener('focusin', async event => {
    if (!event.isTrusted || !(event.target instanceof HTMLInputElement)) return;
    const type = event.target.type;
    if (!['password', 'text', 'email', 'tel'].includes(type)) return;
    const container = event.target.form || document;
    if (type !== 'password' && !container.querySelector('input[type="password"]')) return;
    const {username,password} = fields(container);
    if (!password || password.value || ![username,password].includes(event.target)) return;
    const requestedUsername = username?.value || '';
    const saved = await ipcRenderer.invoke('passwords:fill',requestedUsername).catch(() => null);
    if (!saved || password.value || !password.isConnected || (username?.value || '') !== requestedUsername) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    for (const [input,value] of [[username,saved.username],[password,saved.password]]) {
      if (!input) continue;
      setter.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }
  });
}
