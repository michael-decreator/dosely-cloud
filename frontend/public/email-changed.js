const fragment=new URLSearchParams(location.hash.slice(1)),query=new URLSearchParams(location.search);
if(fragment.has("error")||query.has("error"))document.getElementById("status").textContent="This confirmation link could not be verified. Try the newest confirmation email or request a new change.";
history.replaceState(null,"",location.pathname);
