async function loadChannel(){
  try{
    const r=await fetch("/api/channel");
    if(r.status===401) return;
    const d=await r.json();
    if(!r.ok) throw new Error(d.error||"Could not load channel");
    document.getElementById("channel-title").textContent=d.title||"YouTube channel connected";
    document.getElementById("channel-info").textContent=d.customUrl||"Your channel is connected to this session.";
    document.getElementById("status").textContent="● Connected";
    document.getElementById("status").style.color="#77e4dc";
    document.getElementById("subs").textContent=Number(d.subscribers||0).toLocaleString();
    document.getElementById("views").textContent=Number(d.views||0).toLocaleString();
    document.getElementById("videos").textContent=Number(d.videoCount||0).toLocaleString();
    document.getElementById("disconnect").classList.remove("hidden");
  }catch(e){document.getElementById("channel-info").textContent=e.message;}
}
document.getElementById("disconnect").addEventListener("click",async()=>{
  await fetch("/auth/logout",{method:"POST"});
  location.reload();
});
loadChannel();