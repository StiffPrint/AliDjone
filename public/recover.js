// URL fragments are never sent in HTTP requests or Referer headers.
let recoveryToken = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const form = document.getElementById('recovery-form');
const message = document.getElementById('recovery-message');
const showLogin = login => {
  const link=document.querySelector('a');
  link.href='/?login='+encodeURIComponent(login);
};
if (!/^[\w-]{43}$/.test(recoveryToken)) {
  form.hidden = true;
  message.textContent = 'Для восстановления нужна персональная одноразовая ссылка.';
}
else {
  form.hidden=true;
  message.textContent='Проверяем ссылку…';
  fetch('/api/admin-recovery/status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:recoveryToken})})
    .then(async response=>{const result=await response.json();if(!response.ok)throw Error(result.error);
      showLogin(result.login);
      message.textContent=result.used
        ? 'Пароль по этой ссылке уже сохранён. Логин: '+result.login+'. Перейдите ко входу и введите установленный пароль.'
        : 'Восстанавливаем аккаунт: '+result.login;
      form.hidden=result.used;
    }).catch(error=>{message.textContent=error.message;});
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
    showLogin(result.login);
    recoveryToken = '';
    form.reset(); form.hidden = true;
    message.textContent = 'Пароль сохранён. Логин: ' + result.login + '. Теперь перейдите ко входу. Эта ссылка больше не работает.';
  } catch(error) { message.textContent = error.message; }
  finally {button.disabled = false;}
};
