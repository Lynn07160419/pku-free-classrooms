// Open the same disclosures a user opens before selecting a place or repeat rule.
async function clickPlace(page, selector) {
  if(!await page.locator(selector).isVisible())await page.locator('#course-place-selector summary').click();
  await page.locator(selector).click();
}
async function showRecurrence(page) {
  if(await page.locator('#recurrence-details').getAttribute('open')===null)await page.locator('#recurrence-details summary').click();
}
async function selectQueryBuilding(page,name){
  await openQueryLocation(page);
  const selected=await page.locator('#building-choices [aria-pressed=true]').evaluateAll(
    buttons=>buttons.map(button=>button.dataset.choose)
  );
  if(name!=='all'&&selected.some(building=>building!=='all'&&building!==name)){
    await page.locator('[data-choose="all"]').click();
    await openQueryLocation(page);
  }
  const choice=page.locator(`[data-choose="${name}"]`);
  if(name==='all'||await choice.getAttribute('aria-pressed')!=='true')await choice.click();
  if(await page.locator('#building-selector').getAttribute('open')!==null)await page.locator('#building-selector summary').click();
}
async function openQueryLocation(page){
  if(await page.locator('#building-selector').getAttribute('open')===null)await page.locator('#building-selector summary').click();
}
async function selectQueryFloor(page,floor){
  await openQueryLocation(page);
  await page.locator(`[data-floor="${floor}"]`).click();
}
module.exports={clickPlace,showRecurrence,selectQueryBuilding,openQueryLocation,selectQueryFloor};
