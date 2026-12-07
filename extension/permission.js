document.getElementById('allow').onclick = async () => {
  const msg = document.getElementById('msg');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of stream.getTracks()) t.stop();
    msg.textContent = 'Done. You can close this tab and press "Start talking" in the side panel.';
  } catch (err) {
    msg.textContent = `Chrome said no (${err.name}). Allow the microphone for this extension in the address bar's site settings, then try again.`;
  }
};
