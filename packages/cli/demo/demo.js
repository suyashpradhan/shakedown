const get = (id) => document.getElementById(id);
function pick(fix) {
  get("fixed").setAttribute("aria-pressed", String(fix));
  get("original").setAttribute("aria-pressed", String(!fix));
  get("prop").textContent = fix ? "tone" : "variant";
  get("prop").classList.toggle("fixed", fix);
  get("badge").classList.toggle("fixed", fix);
  get("attr").textContent = fix ? 'data-tone="danger"' : 'data-tone="neutral"';
  document.querySelector("#hint strong").textContent = fix ? "Now it’s red." : "Why gray?";
  document.querySelector("#hint span").textContent = fix
    ? "Badge reads tone, so the danger color takes effect."
    : "Badge ignores the unknown prop and falls back to its neutral color.";
}
get("fixed").onclick = () => pick(true);
get("original").onclick = () => pick(false);
