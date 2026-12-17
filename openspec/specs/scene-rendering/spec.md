# scene-rendering Specification

## Purpose

把统一场景表示通过可替换的渲染引擎转换为可视结果，内置 WebGL 实现并支持后续扩展其他引擎，同时尊重用户的渲染可选设置。

## Requirements

### Requirement: 按选项执行渲染
系统 SHALL 仅在用户请求渲染且文件被判定为可渲染时执行渲染节点；否则跳过该节点。

#### Scenario: 用户请求渲染
- **WHEN** 用户请求渲染且文件已成功解析为场景表示
- **THEN** 系统 SHALL 调用渲染引擎产出可视结果

#### Scenario: 用户未请求渲染
- **WHEN** 用户未请求渲染
- **THEN** 系统 SHALL 跳过渲染节点，不产出渲染产物，也不因此判定流程失败

### Requirement: 渲染引擎可替换
系统 SHALL 通过引擎标识选择已注册的渲染引擎；默认使用 WebGL 引擎，且新增引擎（如 Three.js）不得要求修改流水线主干。

#### Scenario: 使用默认引擎
- **WHEN** 用户未指定渲染引擎
- **THEN** 系统 SHALL 使用默认的 WebGL 引擎渲染场景表示

#### Scenario: 使用扩展引擎
- **WHEN** 用户指定一个已注册的扩展引擎（如 Three.js）
- **THEN** 系统 SHALL 使用该引擎渲染，并记录所用引擎标识

#### Scenario: 指定未注册引擎
- **WHEN** 用户指定一个未注册的渲染引擎
- **THEN** 系统 SHALL 输出明确错误并列出可用引擎，而不得静默回退到默认引擎

### Requirement: 渲染结果可核验
系统 SHALL 在渲染结果中记录所用引擎标识与渲染产物位置，供用户核验与后续导出使用。

#### Scenario: 查看渲染信息
- **WHEN** 渲染完成
- **THEN** 系统 SHALL 返回渲染产物位置、引擎标识与渲染状态
