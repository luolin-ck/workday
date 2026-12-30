# 会议组件与模型许可

本页记录会议转写试用版的依赖、改动和随包声明。操作步骤见[使用指南](guide.zh-CN.md#会议转写与纪要)。

## 构建和下载

在 Apple 芯片 Mac 上按[开发环境](guide.zh-CN.md#开发环境)准备依赖并安装 Swift 6 工具链。运行 `npm run build:meetings` 单独构建麦克风和分人组件。安装应用或编译组件都不会下载语音模型。

校验值和版本分别保存在 [npm 锁文件](../package-lock.json)、[分人构建脚本](../scripts/build/build-meeting-speakers.cjs)和[模型清单](../src/main/meetings/pack.ts)。首次构建从 GitHub 下载固定版本的 FluidAudio 源码包，校验 SHA-256 后提取所需文件。

V3 仍只有一个可选会议包。点「下载并安装」后从 Hugging Face 下载 39 个文件，共 1,429,360,639 字节（约 1.43 GB）。点「更新」可复用校验通过的文件。V2 完整时仅需下载 21,628,481 字节（约 22 MB），V1 完整时需下载 1,230,302,386 字节。请为暂存完整新包预留约 1.5 GB 空间。WorkDay 逐个核对文件大小和 SHA-256，通过引擎加载检查后再替换旧包。

## 离线验证

开发时可用公开样音验证本机引擎，不打开麦克风。先完成组件和 TypeScript 构建，将清单中的所有文件按各自的 `name` 路径放入 `test-data/meeting-asr-fixture/`，同时将[对应版本的中英样音](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/resolve/98590b7ed6443e77b714204da2757d75e1a642f4/test_wavs/1.wav)放到该目录的 `test_wavs/1.wav`。样音 SHA-256 为 `8bfb42c963e623ebab31b81ff4404867d07d3102507c87ac14577c4c61663b8c`。

断网后运行 `node scripts/fixtures/meeting-speech-probe.cjs`。脚本在独立临时目录验证数据包、模型加载、转写、分人时间轴和移除流程。此检查使用本地文件模拟下载流，无法验证安装包实际联网和系统麦克风授权。

用两位发言人轮流说话的 16 kHz 单声道 S16LE 样音运行 `node scripts/fixtures/meeting-review-probe.cjs 模型目录 样音.pcm`，验证自动分人、指定人数、暂停及静音。运行 `node scripts/fixtures/meeting-review-exit.cjs 模型目录` 可用空输入检查应用退出后分析进程是否随之退出。

## 来源和许可

| 用途 | 来源 | 上游许可 |
| --- | --- | --- |
| 中英文实时转写 | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 的 `sherpa-onnx-node` 和 macOS 原生包 2.0.4 | [Apache-2.0](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/LICENSE) |
| 推理运行库 | 上述原生包内的 [ONNX Runtime](https://github.com/microsoft/onnxruntime) | [MIT](https://github.com/microsoft/onnxruntime/blob/v1.28.2/LICENSE)，另见[第三方声明](https://github.com/microsoft/onnxruntime/blob/v1.28.2/ThirdPartyNotices.txt) |
| 转写模型与词表 | [csukuangfj 双语 Zipformer，固定版本 98590b7](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/blob/98590b7ed6443e77b714204da2757d75e1a642f4/README.md) | 模型卡标注 Apache-2.0 |
| 整句校正 | [Fun-ASR Nano INT8 及 Qwen3 词表，固定版本 6f16bd3](https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/tree/6f16bd378457e13f36ccf3910df9017f96c346fb) | [转换说明](https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/blob/6f16bd378457e13f36ccf3910df9017f96c346fb/README.md)列出来源，未单独声明转换文件的许可。权重和词表由用户从上游按需下载 |
| 发言人区分 | [FluidAudio，固定版本 503b4bd](https://github.com/FluidInference/FluidAudio/tree/503b4bd1bbf7220882de39fe8ae6716aae4132da) | [Apache-2.0](https://github.com/FluidInference/FluidAudio/blob/503b4bd1bbf7220882de39fe8ae6716aae4132da/LICENSE) |
| 聚类 | FluidAudio 使用的 fastcluster | [BSD 2-Clause](https://github.com/FluidInference/FluidAudio/blob/503b4bd1bbf7220882de39fe8ae6716aae4132da/ThirdPartyLicenses/fastcluster-LICENSE.md) |
| 分人模型 | [NVIDIA Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) 的 [Fluid Inference Core ML 转换版，固定版本 25a90f9](https://huggingface.co/FluidInference/nemotron-3-diarization-coreml/blob/25a90f97f254428d4b30374b76af9c74fdee8327/README.md) | 转换版模型卡标注 OpenMDW-1.1 |
| 会后分人校正 | [pyannote Community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) 的 [Fluid Inference Core ML 转换版，固定版本 7eab74f](https://huggingface.co/FluidInference/speaker-diarization-coreml/blob/7eab74f3463c736418d0eb10296261ae581146c9/README.md) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，适用范围见[声明](https://huggingface.co/FluidInference/speaker-diarization-coreml/blob/7eab74f3463c736418d0eb10296261ae581146c9/NOTICE.md) |

WorkDay 编译 FluidAudio 中流式分人和离线校正所需的 Swift 文件。运行时从已校验的会议包加载模型。实时分人使用 Nemotron 3 的 `fast32` 配置，模型按 10 毫秒一帧输出发言人活动。该间隔是输出精度，实际显示还需等待音频分块和推理。

会后校正使用 pyannote 分段、WeSpeaker 声音特征和 BUT Speech@FIT 的 PLDA 参数。Fluid Inference 将上游组件转换成适配 Apple 设备的 Core ML 模型，并将 FBank 前端与特征提取分开。WorkDay 按原样下载这批转换文件，包括 `Segmentation.mlmodelc`、`FBank.mlmodelc`、`Embedding.mlmodelc`、`PldaRho.mlmodelc` 及 `plda-parameters.json`。会议包根目录保留上游的 `LICENSE`、`NOTICE.md` 和含论文引用的 `README.md`。

Zipformer 先出字幕和字词时间。停顿或达到约 12 秒时，Fun-ASR Nano 在本机重新识别这一段，使用内置技术词表。修订后的词沿用相同词的时间，替换部分按原有时间估算。重叠或证据不足时显示「未知发言人」。

[校正进程](../native/meeting-speakers-swift/Review/MeetingVoiceReview.swift)在本机内存里每批处理 32 秒音频，相邻批次重叠 8 秒。提取特征后清除已用完的采样。暂停时处理完本段余音并清空音频缓冲。声音特征仅用于同一场录制，结束时按自动估计或用户提供的发言人数聚类，分析完清除。主进程只接收匿名编号和发言区间，[校正失败时保留实时结果](../src/main/meetings/controller.ts)。录音与声纹不写入会议记录、声音特征库或模型包。

## 随包声明与验证范围

- 两个架构的 `Contents/Resources/app/dist/renderer/` 均包含 [sherpa-onnx 许可](../public/sherpa-onnx-LICENSE.txt)、[ONNX Runtime 许可](../public/onnxruntime-LICENSE.txt)和[第三方声明](../public/onnxruntime-ThirdPartyNotices.txt)。Apple 芯片版还在 `Contents/Resources/app/FluidAudio-LICENSE.txt` 中附上 FluidAudio 的许可和修改说明，以及 fastcluster 的许可。
- 安装包和增量包均不含模型或词表。若将来改用镜像、随包分发或更换模型，须另行核对转换权重和词表的许可范围、署名和分发条件。
- V3 另用公开 [AISHELL-4](https://www.openslr.org/111/) 的 4 分钟四人中文远场片段验证了会后校正，并单独模拟实时结果误合为一人，检查能否重新分开。样本量有限，无法据此估算普遍准确率。
- 正式签名的安装包仍需验证麦克风授权、首次下载、断网运行及移除模型。长会、多人抢话和不同设备的效果需要更多实测。
