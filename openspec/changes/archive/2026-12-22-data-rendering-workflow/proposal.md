# Proposal

## Why

井轨迹表格已正确解析，但没有预建几何时，工作台无法按用户要求连线。旧服务还会把接口缺失表现为 JSON 解析错误。本变更补录已交付的修复。

## What Changes

- 解析后提示填写渲染规则，用户点击一次“渲染结果”即可提交并绘制。
- 按 XYZ 列和原始行序构建折线，保留源坐标并验证 WebGL 绘制结果。
- 区分规则错误、旧服务和解析失败。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `scene-rendering`：补充非模型数据的渲染规则、表格轨迹构建与坐标精度要求。

## Impact

涉及工作台、任务渲染接口、数据渲染员、WebGL 绘制器和 HTTP 回归测试。模型文件直绘流程不变。
