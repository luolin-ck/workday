async function openConversationFlows(page) {
  const navigation = page.getByRole('navigation', {name:'全局导航'});
  await navigation.getByRole('button', {name:'工作流', exact:true}).click();
  await page.getByRole('heading', {name:'工作流', level:1, exact:true}).waitFor();
  await page.getByRole('complementary', {name:'对话流程目录', exact:true}).waitFor();
}

module.exports = {openConversationFlows};
