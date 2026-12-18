const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');const path=require('node:path');
// Extra keyword boxes: OR across boxes, AND within a box, optional name/text/race scope.
const baseline=require('./fixtures/search-baseline.json');
const src=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
const shared=src.slice(src.indexOf('function matchesCardSearchFilters('),src.indexOf('function renderSearchResults('));
const context=vm.createContext({});vm.runInContext(baseline.helpers+'\n'+shared,context);
const N=context.normalizeQuery;
const mk=(name,text,race)=>{const card={name,ruby:'',product_code:'',card_type:'クリーチャー',race,text,civilizations:[['火']],cost:['5'],power:['5000']};const faces=context.buildCardFaces(card);return {...card,_faces:faces,_civList:['火'],_isMulti:false,_isMono:true,_nameNorm:N(name),_codeNorm:'',_rubyNorm:''};};
const cards=[mk('ボルシャック・ドラゴン','','アーマード・ドラゴン'),mk('ガイアール・カイザー','スピードアタッカー','ハンター/ドラゴン'),mk('普通のハンター','ガイアールを探す',' ハンター'),mk('水の兵','','リキッド・ピープル')];
const run=boxes=>cards.filter(c=>context.matchesCardSearchFilters(c,{slideConditions:boxes.map(([words,type])=>({type,keywords:words.split(' ').map(N)}))})).map(c=>c.name);
test('separate boxes are OR, words in one box are AND',()=>{
 assert.deepEqual(run([['ハンター ドラゴン','all']]),['ガイアール・カイザー']);
 assert.deepEqual(run([['ハンター','all'],['リキッド','all']]),['ガイアール・カイザー','普通のハンター','水の兵']);
 assert.deepEqual(run([]),cards.map(c=>c.name));
});
test('name scope ignores ability text; text and race scopes stay in their field',()=>{
 assert.deepEqual(run([['ガイアール','all']]),['ガイアール・カイザー','普通のハンター']);
 assert.deepEqual(run([['ガイアール','name']]),['ガイアール・カイザー']);
 assert.deepEqual(run([['ガイアール','text']]),['普通のハンター']);
 assert.deepEqual(run([['ドラゴン','race']]),['ボルシャック・ドラゴン','ガイアール・カイザー']);
 assert.deepEqual(run([['ガイアール','name'],['リキッド','race']]),['ガイアール・カイザー','水の兵']);
});
