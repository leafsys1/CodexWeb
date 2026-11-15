# 手机输入框回车换行修复

后续真机反馈表明该设备区分方案仍未解决误发。当前统一规则及验证见 [Enter 换行修复](2026-11-15-enter-newline.md)。

此前把桌面 Enter 发送规则应用到所有设备，手机输入法的换行键因此可能误发送草稿。

- 电脑保留 Enter 发送、Shift+Enter 换行；Ctrl+Enter 兼容发送。
- 手机和平板 Enter 换行，点击发送箭头发送；Ctrl+Enter 仍可用于外接键盘发送。
- 手机的斜杠命令菜单展开时，Enter 也保持换行，不选择命令或发送。
- 中文输入法组合态和 keyCode 229 仍优先保护；发送按钮提示按设备区分，并为手机设置 `enterKeyHint="enter"`。
- 设备判断优先参考移动设备提示，兼容常见 Android/iOS 标识及使用桌面标识的触控 iPad。窗口变窄或电脑带触屏不作为移动端的唯一依据。浏览器修改设备标识时仍可能影响识别。

类型检查和前端构建通过。8 种设备配置共 45 项浏览器检查通过，覆盖手机/平板换行、发送按钮、输入法确认、兼容快捷键，以及电脑窄窗口和触屏电脑的原有行为。浏览器自动化使用移动设备配置、键盘事件和组合态标记核验；不等于在真实手机输入法上人工验收。上线采用前端资源保留、入口最后替换，不重启后端。

参考：[MDN enterKeyHint](https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/enterKeyHint)、[MDN mobile 设备提示](https://developer.mozilla.org/en-US/docs/Web/API/NavigatorUAData/mobile)。提示属性只影响虚拟键盘标签；防误发送由键盘处理逻辑保证。
