// URL fragments are never sent in HTTP requests or Referer headers.
let recoveryToken = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const form = document.getElementById('recovery-form');
const message = document.getElementById('recovery-message');
if (!/^[\w-]{43}$/.test(recoveryToken)) {
  form.hidden = true;
  message.textContent = 'Для восстановления нужна персональная одноразовая ссылка.';
}
form.onsubmit = async event => {
  event.preventDefault();
  const values = new FormData(form);
  if(values.get('password') !== values.get('confirmation')) {
    message.textContent = 'Пароли не совпадают'; return;
  }
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const response = await fetch('/api/admin-recovery', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:recoveryToken,password:values.get('password')})});
    const result = await response.json();
    if(!response.ok) throw Error(result.error || 'Не удалось сохранить пароль');
    recoveryToken = '';
    form.reset(); form.hidden = true;
    message.textContent = 'Пароль сохранён. Логин: ' + result.login + '. Теперь перейдите ко входу. Эта ссылка больше не работает.';
  } catch(error) { message.textContent = error.message; }
  finally {button.disabled = false;}
};
