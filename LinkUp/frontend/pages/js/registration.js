(() => {
  const registerForm = document.getElementById('registerForm');
  const loginForm = document.getElementById('loginForm');
  if (!registerForm || !loginForm) return;
  if (new URL(window.location.href).searchParams.get('tab') === 'register') {
    document.querySelector('[data-switch-tab="register"]')?.click();
  }
  function wire(form, kind) {
    const registering = kind === 'register';
    const username = document.getElementById(registering ? 'registerUsername' : 'loginUsername');
    const password = document.getElementById(registering ? 'registerPassword' : 'loginPassword');
    const button = form.querySelector('button[type="submit"]');
    const feedback = document.getElementById(registering ? 'registerFeedback' : 'loginFeedback');
    let submitting = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submitting) return;
      const length = Array.from(password.value).length;
      if (registering && (length < 15 || length > 128)) {
        feedback.textContent = 'Password must contain 15–128 characters.'; return;
      }
      submitting = true; button.disabled = true;
      const original = button.textContent;
      button.textContent = registering ? 'Creating account...' : 'Signing in...';
      feedback.textContent = '';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(`/api/auth/${kind}`, {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          signal: controller.signal, body: JSON.stringify({ username: username.value, password: password.value }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Request failed');
        password.value = '';
        if (registering) {
          document.getElementById('loginUsername').value = result.user.username;
          registerForm.hidden = true;
          const success = document.getElementById('registerSuccess');
          if (success) success.hidden = false;
          feedback.textContent = `Account created for ${result.user.username}. You can sign in now.`;
        } else {
          // The server set an HttpOnly cookie. No credential is stored in JS storage.
          window.location.assign('/frontend/pages/messenger.html');
        }
      } catch (error) {
        feedback.textContent = error.name === 'AbortError' ? 'Request timed out; please retry.'
          : error instanceof TypeError ? 'Could not reach the server. Please try again.' : error.message;
      } finally {
        clearTimeout(timer); submitting = false; button.disabled = false; button.textContent = original;
      }
    });
  }
  wire(registerForm, 'register'); wire(loginForm, 'login');
})();
