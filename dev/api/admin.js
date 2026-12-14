import {change,respond,failure,requirePost,httpError,assertOwner,requireString,validDigits,gameLocked,audit,publicState,gameNames,writableGameNames} from './_common.js';
const score=n=>Number.isInteger(n)&&n>=0&&n<=250;
const currentTeams=g=>Array.isArray(g.teams)&&g.teams.length===2?g.teams:['Cincinnati Bengals','Pittsburgh Steelers'];
const validateTeams=(top,side)=>{const a=requireString(top,48),b=requireString(side,48);if(!a||!b)throw httpError(400,'Enter both team names before saving');if(a.toLowerCase()===b.toLowerCase())throw httpError(400,'Choose two different team names');return [a,b]};
export default async function handler(req,res){try{
  requirePost(req);
  const body=req.body||{},action=body.action;
  const {state}=await change(s=>{
    assertOwner(req,s);
    const game=s.games.find(g=>g.id===s.activeId);if(!game)throw httpError(409,'Active game missing');
    if(body.gameId!==game.id || body.revision!==s.revision)
      throw httpError(409,'The active game or board changed. Refresh and review before saving.');
    if(action==='name'){
      if(gameLocked(game))throw httpError(409,'This game is locked. Square assignments are read-only until a new game is prepared.');
      const i=Number(body.square)-1;if(!Number.isInteger(i)||i<0||i>=100)throw httpError(400,'Invalid square');
      const newName=requireString(body.name,55);
      const names=gameNames(s,game),old=names[i];if(old!==body.expected)throw httpError(409,'That square changed. Refresh and review it before saving.');
      if(old===newName)return true;
      writableGameNames(s,game)[i]=newName;audit(s,'name',{gameId:game.id,square:i+1,old,newName});return true;
    }
    if(action==='batchNames'){
      if(gameLocked(game))throw httpError(409,'This game is locked. Spreadsheet assignments cannot be changed.');
      const entries=body.entries;
      if(!Array.isArray(entries)||entries.length<1||entries.length>100)throw httpError(400,'Provide 1–100 square assignments');
      const seen=new Set();let changed=0;
      // Validate the entire batch before writing anything; never silently overwrite recent edits.
      for(const e of entries){
        if(!e||!Number.isInteger(e.square)||e.square<1||e.square>100||seen.has(e.square))throw httpError(400,'Each square must appear once, between 1 and 100');
        seen.add(e.square);
        if(typeof e.name!=='string'||!e.name.trim()||e.name.trim().length>55)throw httpError(400,'Every assignment needs a name of 1–55 characters');
        if(typeof e.expected!=='string'||e.expected!==gameNames(s,game)[e.square-1])throw httpError(409,'The board changed since your preview. Refresh and review the import.');
      }
      for(const e of entries){const i=e.square-1,old=gameNames(s,game)[i],newName=e.name.trim();if(old!==newName){writableGameNames(s,game)[i]=newName;audit(s,'name',{gameId:game.id,square:e.square,old,newName,source:'bulk'});changed++;}}
      return changed;
    }
    if(action==='undoName'){
      if(gameLocked(game))throw httpError(409,'This game is locked. Assignment history cannot be undone.');
      const id=body.eventId;
      if(typeof id!=='string'||!id||id.length>64)throw httpError(400,'Invalid history entry');
      const event=s.audit.find(e=>e.id===id&&e.action==='name'&&e.details?.gameId===game.id);
      if(!event)throw httpError(404,'This change is no longer available to undo');
      const i=event.details.square-1;
      const newer=s.audit.slice(s.audit.indexOf(event)+1).some(e=>(e.action==='name'||e.action==='undoName')&&e.details.square===i+1&&e.details.gameId===game.id);
      if(newer||gameNames(s,game)[i]!==event.details.newName)throw httpError(409,'This square was updated again. Review the latest assignment instead.');
      writableGameNames(s,game)[i]=event.details.old;
      audit(s,'undoName',{gameId:game.id,square:i+1,old:event.details.newName,newName:event.details.old,undid:event.id});return true;
    }
    if(action==='clearCarriedNames'){
      // Exceptional, explicit owner-authorized correction for the selected current game.
      // No historical board, confirmed winner, number assignment, or game score is changed.
      if(body.gameId!==game.id||body.confirm!=='CLEAR_THIS_GAME_ONLY')
        throw httpError(400,'Confirm the current game before correcting carried-over names');
      const squares=body.squares;
      if(!Array.isArray(squares)||squares.length<1||squares.length>100||
        new Set(squares).size!==squares.length||
        squares.some(k=>!Number.isInteger(k)||k<1||k>100))
        throw httpError(400,'Enter each square number once, between 1 and 100');
      const protectedSquares=new Set((game.winners||[]).map(w=>w.square));
      if(squares.some(k=>protectedSquares.has(k)))
        throw httpError(409,'Cannot clear a confirmed winning square. Preserve the recorded result and contact the developer for a payout correction.');
      const names=gameNames(s,game);
      for(const k of squares){
        if(typeof body.expected?.[k]!=='string'||body.expected[k]!==names[k-1])
          throw httpError(409,'One or more squares changed. Refresh and review before clearing.');
      }
      const target=writableGameNames(s,game);let cleared=0;
      for(const k of squares){const old=target[k-1];if(old){target[k-1]='';cleared++;audit(s,'clearCarriedName',{gameId:game.id,square:k,old,newName:''});}}
      return cleared;
    }
    if(action==='teams'){
      if(gameLocked(game))throw httpError(409,'Team names are locked for this game. Create a new week to choose different teams.');
      const teams=validateTeams(body.topTeam,body.sideTeam);
      game.teams=teams;
      if(game.espn?.enabled)game.espn={enabled:false};
      audit(s,'teams',{gameId:game.id,teams});return true;
    }
    if(action==='digits'){
      if(gameLocked(game))throw httpError(409,'Weekly numbers are locked for this game');
      if(!validDigits(body.cols)||!validDigits(body.rows))throw httpError(400,'Use each digit 0–9 exactly once per team');
      game.cols=[...body.cols];game.rows=[...body.rows];game.numbersAssigned=true;audit(s,'digits',{gameId:game.id});return true;
    }
    if(action==='lockDigits'){
      if(gameLocked(game))throw httpError(409,'Weekly numbers are already locked');
      if(game.numbersAssigned!==true)throw httpError(409,'Save this week’s number assignments before locking');
      if(!validDigits(game.cols)||!validDigits(game.rows))throw httpError(400,'Assign all digits 0–9 once per team before locking');
      game.digitsLocked=true;game.lockedAt=new Date().toISOString();audit(s,'lockDigits',{gameId:game.id});return true;
    }
    if(action==='newGame'){
      const label=requireString(body.label,70)||`Week ${s.games.length+1}`;
      if(s.games.length>=80)throw httpError(400,'Maximum games reached');
      const id='game-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
      const previousTeams=currentTeams(game);
      const teams=validateTeams(body.topTeam??previousTeams[0],body.sideTeam??previousTeams[1]);
      s.games.push({id,label,teams,names:Array(100).fill(''),cols:[0,1,2,3,4,5,6,7,8,9],rows:[0,1,2,3,4,5,6,7,8,9],scores:[0,0],digitsLocked:false,numbersAssigned:false,quarter:0,winners:[],createdAt:new Date().toISOString()});
      s.activeId=id;audit(s,'newGame',{id,label,teams});return true;
    }
    if(action==='activate'){
      if(!s.games.some(g=>g.id===body.id))throw httpError(400,'Game not found');s.activeId=body.id;audit(s,'activate',{id:body.id});return true;
    }
    if(action==='score'){
      if(game.quarter>=4)throw httpError(409,'Game is final');
      if(game.digitsLocked!==true)throw httpError(409,'Lock weekly numbers before entering scores');
      if(!score(body.bengals)||!score(body.steelers))throw httpError(400,'Enter whole scores from 0–250');
      game.scores=[body.bengals,body.steelers];if(!game.kickoffAt)game.kickoffAt=new Date().toISOString();audit(s,'score',{gameId:game.id,scores:game.scores});return true;
    }
    if(action==='endQuarter'){
      if(game.quarter>=4)throw httpError(409,'Game is already final');
      if(game.digitsLocked!==true)throw httpError(409,'Lock weekly numbers before awarding a quarter');
      const c=game.cols.indexOf(game.scores[0]%10),r=game.rows.indexOf(game.scores[1]%10),square=r*10+c+1;
      game.winners.push({quarter:game.quarter+1,square,name:gameNames(s,game)[square-1]||'Unclaimed',scores:[...game.scores],at:new Date().toISOString()});game.quarter++;
      audit(s,'endQuarter',{gameId:game.id,quarter:game.quarter,square});return true;
    }
    throw httpError(400,'Unknown admin action');
  });
  return respond(res,200,{...publicState(state),isOwner:true});
}catch(e){failure(res,e);}}