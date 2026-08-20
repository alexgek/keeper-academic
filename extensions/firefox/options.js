// Set this to your deployed Workers URL, e.g. 'https://keeper.<your-subdomain>.workers.dev'.
// If left empty, enter the server URL in the extension's options page instead.
const DEFAULT_SERVER = '';

// Load saved settings
async function loadSettings() {
  const result = await browser.storage.local.get(['serverUrl', 'authToken']);
  document.getElementById('serverUrl').value = result.serverUrl || DEFAULT_SERVER;
  document.getElementById('authToken').value = result.authToken || '';
}

// Save settings
async function saveSettings() {
  const serverUrl = document.getElementById('serverUrl').value.trim();
  const authToken = document.getElementById('authToken').value.trim();

  if (!serverUrl) {
    showStatus('Please enter a server URL', 'error');
    return;
  }

  await browser.storage.local.set({ serverUrl, authToken });
  showStatus('Settings saved successfully!', 'success');
}

// Show status message
function showStatus(message, type) {
  const status = document.getElementById('status');
  status.textContent = message;
  status.className = `status ${type}`;
  status.style.display = 'block';

  setTimeout(() => {
    status.style.display = 'none';
  }, 3000);
}

// Event listeners
document.getElementById('saveBtn').addEventListener('click', saveSettings);
document.addEventListener('DOMContentLoaded', loadSettings);
