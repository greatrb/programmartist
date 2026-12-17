// If anything keeps ProgrammArtist from starting, say it instead of showing
// a blank page. Kept out of index.html so the server can use script-src 'self'.

window.addEventListener("error", (event) => {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = `ProgrammArtist could not start: ${event.message || "unknown error"}`;
  toast.classList.add("show");
});
