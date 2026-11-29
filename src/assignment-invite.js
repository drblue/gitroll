const inviteLink = document.querySelector('[data-copy-assignment-invite]');
const status = document.querySelector('[data-assignment-invite-status]');
const copyDialog = document.querySelector('[data-assignment-invite-copy]');
const copyField = copyDialog?.querySelector('input');
const label = inviteLink?.textContent;
let resetLabel;

inviteLink?.addEventListener('click', async (event) => {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
	event.preventDefault();
	clearTimeout(resetLabel);
	if (status) status.textContent = '';
	try {
		await navigator.clipboard.writeText(inviteLink.href);
	} catch {
		inviteLink.textContent = label;
		copyField.value = inviteLink.href;
		if (!copyDialog.open) copyDialog.showModal();
		copyField.select();
		return;
	}
	inviteLink.textContent = 'Invite link copied';
	if (status) status.textContent = 'Invite link copied.';
	resetLabel = setTimeout(() => { inviteLink.textContent = label; }, 3000);
});
