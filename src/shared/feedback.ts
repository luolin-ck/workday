export const systemFeedbackMessages = [
  '操作失败，请检查输入、连接或磁盘空间后重试。',
  '操作已提交，但界面刷新失败。请刷新页面，勿重复提交。',
  '界面刷新失败，请稍后重试。',
  '外观设置未能恢复，请在设置中重新选择。',
  '密钥已导入。',
  '备份已保存。',
  '恢复副本已创建。',
  '已设为默认 Harness。',
  'MCP 能力发现完成。',
  '组件已整理。',
  '聊天归属已更新。',
  '节假日刷新失败，已保留原有安排。',
  '无法读取凭证状态，请稍后重试。',
  '天气位置已保存。',
] as const;
export type SystemFeedbackMessage = typeof systemFeedbackMessages[number];
