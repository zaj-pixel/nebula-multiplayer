const { WebSocketServer } = require('ws');
const http = require('http');
const crypto = require('crypto');
const PORT = process.env.PORT || 10000;
const rooms = new Map();
const server = http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('Nebula Multiplayer server online');});
const wss = new WebSocketServer({server});
const randRoom=()=>Math.random().toString(36).slice(2,7).toUpperCase();
function roomFor(code){if(!rooms.has(code)) rooms.set(code,{players:new Map(),name:code,world:null,hostId:null,size:'medium'});return rooms.get(code);}
function send(ws,obj){if(ws.readyState===ws.OPEN)ws.send(JSON.stringify(obj));}
function publicPlayer(p){return {id:p.id,name:p.name,x:p.x,y:p.y,mass:p.mass,score:p.score,alive:p.alive!==false,skin:p.skin,pet:p.pet,cells:p.cells||[]};}
function roomList(){return [...rooms.entries()].filter(([code,r])=>code!=='PUBLIC'&&r.players.size).map(([code,r])=>({code,name:r.name||code,count:r.players.size,size:r.size||'medium'}));}
function broadcast(room,obj,except){const msg=JSON.stringify(obj);for(const p of room.players.values())if(p.ws!==except&&p.ws.readyState===p.ws.OPEN)p.ws.send(msg);}
wss.on('connection',ws=>{
 let player=null,room=null;
 ws.on('message',raw=>{let m;try{m=JSON.parse(raw);}catch{return;}
  if(m.type==='listRooms'){send(ws,{type:'roomsList',rooms:roomList()});return;}
  if(m.type==='join'){
   if(player&&room){room.players.delete(player.id);broadcast(room,{type:'playerLeft',id:player.id});}
   const code=(m.room||'').toUpperCase().trim()||randRoom(); if(code.length>24)return send(ws,{type:'error',message:'Invalid room name'});
   room=roomFor(code);room.name=String(m.roomName||code).slice(0,24);if(room.players.size===0){room.size=code==='PUBLIC'?'medium':(['small','medium','large','huge'].includes(m.roomSize)?m.roomSize:'medium');}player={id:crypto.randomUUID(),name:String(m.name||'Player').slice(0,18),x:0,y:0,mass:100,score:0,alive:true,skin:String(m.skin||'default').slice(0,80),pet:String(m.pet||'').slice(0,30),room:code,ws};room.players.set(player.id,player);if(!room.hostId)room.hostId=player.id;
   send(ws,{type:'joined',id:player.id,room:code,hostId:room.hostId,size:room.size||'medium',world:room.world,players:[...room.players.values()].filter(p=>p!==player).map(publicPlayer)});
   broadcast(room,{type:'playerJoined',player:publicPlayer(player)},ws);
  } else if(player&&room&&m.type==='respawn'){
   player.alive=true;player.score=10;player.mass=10;player.cells=[];player.x=0;player.y=0;
   broadcast(room,{type:'playerRespawned',player:publicPlayer(player)},null);
  } else if(player&&room&&m.type==='worldState'&&player.id===room.hostId){const w=m.world;if(w&&Array.isArray(w.foods)&&Array.isArray(w.viruses)&&Array.isArray(w.galaxies)&&Array.isArray(w.coins)){room.world=w;broadcast(room,{type:'worldState',world:w},ws);}}
  else if(player&&room&&m.type==='eatPlayer'){const victim=room.players.get(String(m.victimId||''));if(!victim||victim.id===player.id||victim.alive===false||player.alive===false||!victim.cells?.length||!player.cells?.length)return;let valid=false;for(const a of player.cells){for(const b of victim.cells){const dx=a.x-b.x,dy=a.y-b.y,d=Math.hypot(dx,dy);if(a.mass>b.mass*1.15&&d<Math.max(a.radius*0.85,a.radius-b.radius*0.15)){valid=true;break;}}if(valid)break;}if(!valid)return;const award=Math.max(0,Math.floor(Number(victim.score)||0));victim.cells=[];victim.mass=0;victim.score=0;victim.alive=false;player.score=Math.max(10,Math.floor(Number(player.score)||10))+award;broadcast(room,{type:'playerEaten',victimId:victim.id,killerId:player.id,award,killerScore:player.score});broadcast(room,{type:'playerState',player:publicPlayer(player)},null);}
  else if(player&&room&&m.type==='chat'){const text=String(m.text||'').trim().slice(0,240);if(text)broadcast(room,{type:'chat',id:player.id,name:player.name,text},null);}
  else if(player&&room&&m.type==='eject'){const pellet=m.pellet;if(pellet&&[pellet.x,pellet.y,pellet.vx,pellet.vy,pellet.mass,pellet.radius].every(Number.isFinite))broadcast(room,{type:'eject',id:player.id,pellet:{x:pellet.x,y:pellet.y,vx:pellet.vx,vy:pellet.vy,mass:pellet.mass,radius:pellet.radius,color:String(pellet.color||'#5eead4').slice(0,20),expiresIn:5000}},ws);}
  else if(player&&room&&m.type==='state'){player.x=Number.isFinite(m.x)?Math.max(-1e7,Math.min(1e7,m.x)):player.x;player.y=Number.isFinite(m.y)?Math.max(-1e7,Math.min(1e7,m.y)):player.y;const incomingMass=Number(m.mass);if(Number.isFinite(incomingMass))player.mass=Math.max(1,Math.min(1e7,incomingMass));const incomingScore=Number(m.score);if(Number.isFinite(incomingScore))player.score=player.alive===false?0:Math.max(10,Math.min(1e9,incomingScore));player.name=String(m.name||player.name).slice(0,18);player.skin=String(m.skin||player.skin).slice(0,80);player.pet=String(m.pet||player.pet).slice(0,30);if(Array.isArray(m.cells)&&player.alive!==false){player.cells=m.cells.slice(0,16).map(c=>({x:Number(c.x),y:Number(c.y),mass:Number(c.mass),radius:Number(c.radius)})).filter(c=>[c.x,c.y,c.mass,c.radius].every(Number.isFinite)&&c.mass>0&&c.radius>0&&Math.abs(c.x)<=1e7&&Math.abs(c.y)<=1e7&&c.mass<=1e7&&c.radius<=1e5);}broadcast(room,{type:'playerState',player:publicPlayer(player)},ws);}
 });
 ws.on('close',()=>{if(player&&room){room.players.delete(player.id);if(room.hostId===player.id){room.hostId=room.players.keys().next().value||null;room.world=null;}broadcast(room,{type:'playerLeft',id:player.id,hostId:room.hostId});if(!room.players.size)rooms.delete(player.room);}});
});
server.listen(PORT,()=>console.log(`Nebula server listening on ${PORT}`));
