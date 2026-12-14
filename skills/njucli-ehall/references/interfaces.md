# EHall 接口

## 网上办事大厅

以下路径相对 `https://ehall.nju.edu.cn`。

| 方法 | 路径 | 契约 |
| --- | --- | --- |
| GET | `/jsonp/ywtb/onlineYwtbApps` | 默认服务目录；`result=success`，`data` 为应用数组，取 `appId/appName/hasPermission` |
| GET | `/jsonp/ywtb/searchAppAndService?searchKey=...` | 关键词搜索；`result=success`，读取 `data.appList`，字段同目录；关键词可匹配应用描述 |
| POST | `/taskcenterapp/sys/taskCenter/taskNew/getTaskRestful.do` | `flag=1/2/3` 分别为待办、已办、我发起 |
| POST | `/taskcenterapp/sys/taskCenter/taskNew/queryProcessTrack.do` | `state=1/2/3` 分别为进行中、已完成、已撤销 |

服务入口使用 `/appShow?appId=...`，结果中省略含会话参数的内部表单链接。

## 空闲教室

[本科生院使用说明](https://jw.nju.edu.cn/34/39/c24683a603193/page.htm)确认 EHall 提供空闲教室查询。每次调用先访问[官方应用入口](https://ehall.nju.edu.cn/appShow?appId=4768402106681759)，由跳转建立应用权限，再复用同一 EHall 会话请求业务接口。应用根目录为 `https://ehallapp.nju.edu.cn/jwapp/sys/kxjas`；以下路径均为表单编码的 POST。

| 路径 | 参数与结果 |
| --- | --- |
| `zd/getXxxqdqx.do` | 校区字典，读取 `datas.code.rows` 的 `id/name` |
| `modules/kxjas/jxlcx.do` | `XXXQDM` 为校区；读取 `datas.jxlcx.rows` 的 `JXLDM/JXLMC` |
| `modules/kxjscx/cxkxjs.do` | `KXRQ/XXXQDM/KSJC/JSJC` 为日期、校区及起止节次；可选 `JXLDM` 限定教学楼，`querySetting=[]` |

成功码为 `code=0`。空闲教室取 `datas.cxkxjs.totalSize/rows`；展示字段为 `JASMC`、`XXXQDM_DISPLAY`、`JXLDM/JXLDM_DISPLAY`、`JASLXDM_DISPLAY`、`KXSJ`、`SKZWS/KSZWS`。座位数字符串转为数值，缺失值保留为 `null`。查询必须带起止节次，连续节次表示整个区间均空闲。接口一次返回全部匹配结果。指定楼栋时，按返回的 `JXLDM` 精确筛选并计算总数：实测上游将 `111` 同时匹配到 `11` 和 `111`。

接口与字段已通过认证后的实际请求核对。

## 研究生节假日行程登记

[官方入口](https://ehall.nju.edu.cn/appShow?appId=6092355728536569)，业务根路径为 `https://ehallapp.nju.edu.cn/xxfw/sys/yjsjjrlfxappnju/`。以下接口均为 POST，采用表单编码。

### 查询

页面 `pageMeta.params.userId` 提供当前身份；应用初始化后设置当前角色。所有个人记录按该身份核对。

| 路径 | 参数与结果 |
| --- | --- |
| `modules/apply/getStuIndexPage.do` | `data={}`；`PAGE=WDJ/YDJ/WXDJ` 对应待填报、已登记、无需登记；`SZOBJ` 为假期，`SQOBJ.WID` 为当前记录 |
| `modules/register.do` | `*json=1`，取得表单模型和字典 URL |
| `modules/register/cxxsjbxxdz.do` | 按 `XSBH` 读取本人基本信息 |
| `modules/register/xsdjlsjlbg.do` | `pageNumber/pageSize` 分页，按 `DJRQ` 取最近登记 |
| `modules/apply/getCurStuApply.do` | `data={WID}`，返回登记详情 |
| `modules/register/cxxsdjjjrbddz.do` | 按本人、假期、学年读取主记录 `WID/DJBH`、日期和交通信息 |

`data` 参数使用 JSON 字符串。假期字段为 `JJRDM/JJRMC/XN/JJRKSRQ/JJRJSRQ/DJJSRQ`；交通方式和目的地字典分别取表单 `xsdjqxmxbd` 控件的 `BY1/BY3`，字典地址位于本站 `/xxfw/code/`。目的地接受城市及下级地区名称或代码，须唯一匹配。

### 提交

| 输入 | 远端字段 |
| --- | --- |
| 全程留校 `stayOnCampus` | `YL2` |
| `phone/emergencyContact/emergencyPhone` | `YL3/JJLXR/JJLXRDH` |
| 目前住校 `onCampus`、居住地址 `residence` | `YL5/YL6` |
| 假期和学年 | `JJRDM/DJXN` |
| 离校日期、返校日期、返校交通 | `YL1/YJFXRQ/YL4` |
| 每站日期、目的地、地址、交通、班次 | `KSRQ/JSRQ/BY3/XXDZ/BY1/BY2` |

每次离返校由 `commoncall/callQuery/zdscwid-MINE-QUERY.do` 生成 `DJBH`。明细保存至 `commoncall/call/T_JJR_DJ_MX-DATAMODEL-ADD.do`，参数为 `requestParams=JSON.stringify(明细)`、`actionType=DATAMODEL`、`actionName=T_JJR_DJ_MX`、`dataModelAction=ADD`；成功码为 `resultCode=00000`。按 `DJBH` 从 `commoncall/callQuery/xsdjqxmxbd-MINE-QUERY.do` 回读后，总登记提交至 `modules/holiday/SaveRegister.do`，参数为 `data=JSON.stringify({data: parents})`。

总登记 `code=0` 后核对已登记状态、本人、当前假期及对应主记录和明细。明细保存立即生效；中途失败返回 `stage/registrationIds` 供核查，提交不自动重放。

### 联系资料

当前账号的 `ehall.json` 保存 `{userId, contacts}`，权限 0600；仅在身份一致时复用。当前官方资料优先，其次缓存，缺失时读取最近本人登记。该文件只保存联系方式和住宿资料；本次行程由输入提供。`--dry-run` 校验并返回计划，保留原有联系人默认值。

### 验证范围

公开目录、登录后查询和预览已验证；2026-10-03 通过 CLI 完成单次离返校、单站行程正式提交及逐项回读。留校、多次离返校、多站行程的实网提交待验收。

## 研究生教务

应用由 [EHall 服务目录](https://ehall.nju.edu.cn/) 进入。请求前访问对应 `appShow?appId=...` 和应用首页，以下根路径均位于 `https://ehallapp.nju.edu.cn/gsapp/sys/`。

| 能力 | appId | 根路径 |
| --- | --- | --- |
| 成绩 | `5094115980385668` | `wdcjapp/` |
| 考试 | `5051542166524964` | `wdksapp/` |
| 课表 | `4979568947762216` | `wdkbapp/` |
| 培养方案 | `5006012186614764` | `wdpyfaapp/` |

### 成绩与考试

| 方法 | 相对应用根路径 | 用途 |
| --- | --- | --- |
| POST | `modules/wdcj/xscjcx.do` | 成绩 |
| GET | `modules/ksxxck/getXnxqList.do` | 考试学期 |
| POST | `modules/ksxxck/wdksxxcx.do` | 考试安排 |
| POST | `modules/ksxxck/wdkckcxxcx.do` | 考查安排 |

成绩映射 `XNXQDM_DISPLAY/KCDM/KCMC/KCLBMC/XF/CJXSZ/SFJG`。考试按学期、当前学号和 `SFFBKSAP=1` 查询；考试与考查分别使用 `KSAPWID` 非空和为空条件。

### 课表与培养方案

| 方法 | 相对应用根路径 | 用途 |
| --- | --- | --- |
| POST | `modules/xskcb/kfdxnxqcx.do` | 可查课表学期 |
| GET | `wdkcb/initXsxx.do?XH=` | 当前学号，供考试与培养方案查询 |
| POST | `modules/xskcb/xspkjgcx.do` | 课表，参数 `XNXQDM/XH` |
| POST | `modules/pyfaxq/gjxhcxdyfadm.do` | 由学号取得 `FADM` |
| POST | `modules/pyfaxq/facx.do` | 方案详情 |
| POST | `modules/pyfaxq/wdFacxPyfakclbxfyqcx.do` | 分类学分要求 |
| POST | `modules/pyfaxq/pyfakcxxcx.do` | 方案课程 |

课表使用 `KCDM/KCMC/BJMC/JSXM/XQ/KSJCDM/PKSJDD/JASMC/XQDM_DISPLAY`，保留学校返回的节次和地点。培养方案学分要求取响应首项的 `falxdykclbxfyqResults`，字段为 `KCLBDM_DISPLAY/ZDXF/ZGXF`；其余列表取 `datas.<action>.rows`。

验证范围：已核对官方页面和登录后的查询接口；完整 CLI 实网结果待核对。

## 本科个人课表

入口为 `https://ehall.nju.edu.cn/appShow?appId=4770397878132218`，随后访问课表 index 和 `changeAppRole/wdkb/20230211151103310.do`。以下路径相对 `https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/modules/`。

| 查询 | 请求 | 响应数据键 |
| --- | --- | --- |
| 学期列表 | `POST jshkcb/xnxqcx.do` | `datas.xnxqcx.rows` |
| 当前学期 | `POST jshkcb/dqxnxq.do` | `datas.dqxnxq.rows` |
| 学期开始日期 | `GET jshkcb/cxjcs.do` | `datas.cxjcs.rows` |
| 结构化课表 | `POST xskcb/cxxszhxqkb.do` | `datas.cxxszhxqkb.rows` |

响应 `code=0` 表示成功。课表参数为 `XNXQDM`、`pageSize`、`pageNumber`；学期列表按 `*order=-DM` 排序。URL 与响应键集中定义在 `scripts/timetable-contract.ts`。

| 字段 | 含义 |
| --- | --- |
| `DM / MC` | 学期 ID / 名称 |
| `XN / XQ / XQKSRQ` | 学年 / 学期 / 开始日期 |
| `JXBID / KCM / SKJS` | 教学班 ID / 课程名 / 教师 |
| `KSJC / JSJC / SKXQ` | 开始节次 / 结束节次 / 星期 |
| `SKZC` | 教学周位图，`1` 表示该周有课 |
| `JASMC / XXXQDM_DISPLAY` | 地点 / 校区 |

接口与响应键参考 `nju-cli/nju-cli`，当前定义见 [课表请求契约](https://github.com/MarcWebber/njucli/blob/main/skills/njucli-ehall/scripts/timetable-contract.ts)。节次钟点参考 [nju-schedule-ics](https://github.com/SuperKenVery/nju-schedule-ics)。课表查询与钟点仍待南大实网逐项核对。

## 研究生选课

[官方入口](https://yjsxk.nju.edu.cn/yjsxkapp/sys/xsxkapp/course_nju.html)。以下路径相对 `https://yjsxk.nju.edu.cn/yjsxkapp/sys/xsxkapp/`。

| 动作 | 请求 | 参数或结果 |
| --- | --- | --- |
| 会话 | `GET xsxkHome/loadPublicInfo_course.do` | `loginUserId / csrfToken` |
| 方案内课程 | `POST xsxkCourse/loadFanCourseInfo.do` | `kind=plan` |
| 公选课程 | `POST xsxkCourse/loadGxkCourseInfo.do` | `kind=public` |
| 已选课程 | `GET xsxkCourse/loadStdCourseInfo.do` | 课程数组 |
| 选课 | `POST xsxkCourse/choiceCourse.do` | `bjdm / lx / csrfToken`；plan 为 `lx=2`，public 为 `lx=1` |
| 选课结果 | `POST xsxkCourse/loadXkjgRes.do` | 查询本次事务结果 |
| 退课 | `POST xsxkCourse/cancelCourse.do` | `bjdm / csrfToken`；`code=1` 成功 |

课程筛选使用 `query_*` 字段，`query_sfym=0` 只查未满课程；分页使用 `pageIndex / pageSize`。

| 字段 | 含义 |
| --- | --- |
| `BJDM / BJMC` | 教学班 ID / 名称 |
| `KCDM / KCMC` | 课程代码 / 名称 |
| `RKJS / KCKKDWMC` | 教师 / 院系 |
| `XQMC / SKYYMC` | 校区 / 授课语言 |
| `XF / PKSJDDMS` | 学分 / 时间地点 |
| `DQRS / KXRS / IS_CONFLICT` | 已选人数 / 容量 / 冲突标记 |

登录状态以 `loadPublicInfo_course.do` 的非空 `loginUserId` 确认。关闭选课期间，该响应仍包含已登录身份，但缺少 `csrfToken`，并通过 `msg` 返回当前开放状态；此时仍可查询可选和已选课程。提交方法需要令牌，缺少令牌时原样报告业务提示。

统一 CLI 已通过真实请求验证方案内、公选课和已选课程查询。选课、结果轮询及退课提交仍待实网核对。

## 研究生奖学金

奖种、申请状态、填写与草稿保存的接口和验证范围见[奖学金填写](scholarship.md)。

## 研究生个人资料接口 (Profile)

### 1. 接口入口与角色切换

- **业务入口**：`https://ehall.nju.edu.cn/appShow?appId=5897665714264135`
- **应用根路径**：`https://ehallapp.nju.edu.cn/xxfw/sys/yjsjbxxappnju/`
- 页面元数据包含 `pageMeta.params.USERID`。

**角色与权限控制：**
1. `POST ../swpubapp/indexmenu/getAppConfig.do?appId=5897665714264135&appName=yjsjbxxappnju` 获取当前 active 角色。
2. `POST ../funauthapp/api/changeAppRole/yjsjbxxappnju/<roleId>.do` 切换角色。
3. `POST ../swpubapp/userinfo/setXgCommonAppRole.do` 参数 `requestParamStr={ROLEID}` 确认应用内角色。

### 2. 批次与表单配置查询

- **批次信息与维护状态**：
  `POST modules/infoStudent/getStuBatchInfo.do`，参数 `requestParamStr={XSBH}`。响应使用 `PCDM`/`SFXS`/`WHKSRQ`/`WHJSRQ`/`XTDQSJ`/`SFYXRCWH`/`SHZT`/`SFTH` 来检查维护开放状态和审核状态。
  `POST modules/infoStudent/getLcslInfo.do`，参数 `data={SLDM}`。流程节点多于1表示需要审核。

- **栏目分组与字段配置**：
  `POST ../swpubapp/baseInfoSet/getSetFzInfo.do`，参数 `requestParamStr={APP,querySetting}`。需要核对 `NRLXDM` 为 `LXDM5` 或 `LXDM3`。
  `POST ../swpubapp/baseInfoSet/getSetNrInfo.do`，参数 `requestParamStr={APP,ID}`（ID为分组id）。返回栏目的 `NRDZ`/`NRDM`/`NRMC`；`CZLX=1,XSKWH=1` 表示该栏目对学生可编辑。
  获取表单规则：`POST modules/baseInfo.do` 或 `modules/wdxx.do`，查询参数 `*json=1`；返回的 `controls` 节点包含 `required`/`hidden`/`readonly`/`dataType`/`dataSize`/`url` 等校验规则。

- **字典选项**：
  `POST` 至同站 `/xxfw/code/` 路径，响应结构为 `datas.code.rows`，从中提取 `id` 和 `name`。

### 3. 分类映射表

| 分类 (kind) | TYPE | NRDZ | model | 接口 |
| --- | --- | --- | --- | --- |
| papers | 10 | JBXXLWQK | xslwqkbd | baseInfo |
| awards | 7 | JBXXXWJL | xsjlxxbd | baseInfo |
| patents | 11 | JBXXZLQK | xszlqkbd | baseInfo |
| books | 13 | JBXXZZQK | xszzqkbd | wdxx |
| projects | 14 | JBXXDSKYXM | dskyxmqkbd | wdxx |

### 4. 数据读写接口

- **读取资料**：
  `POST modules/infoStudent/getStuExtendInfo.do`
  参数：`requestParamStr={TYPE,XSBH}`
  响应：`data` 为记录数组，包含稳定编号 `WID`。

- **保存资料 (新增)**：
  `POST modules/infoStudent/saveStuExtendInfo.do`
  参数：`data=JSON.stringify(保留原记录后追加一条的数组)`。每条记录需包含 `TYPE`/`NRDM`，新增项注入当前 `XSBH`，论文类型要求注入 `YL1=0`。
  响应校验：`returnCode=#E000000000000` 表示成功。保存后必须使用新内容重新回读，获取生成的 `WID`，并验证原记录未被破坏。

- **删除资料**：
  `POST modules/infoStudent/deleteStuExtendInfo.do`
  参数：`requestParamStr=JSON.stringify(已回读待删记录+TYPE+NRDM)`。
  响应校验：回读接口确认指定的 `WID` 消失，且其他记录均保留。

### 5. 附件管理

附件管理路径根为 `https://ehallapp.nju.edu.cn/xxfw/sys/emapcomponent/file/`。

1. **上传临时文件**：
   `POST uploadTempFile.do`
   请求体格式：`multipart` (参数: `scope`, `fileToken`, `storeId=file`, `isSingle=0`, `size=0`, `files[]`)
   响应：返回 `success`/`id`/`name`/`size`。

2. **持久化保存附件**：
   `POST saveAttachment/<scope>/<fileToken>.do`
   请求体格式：普通表单参数 `scope`, `fileToken`, `attachmentParam=JSON.stringify({storeId:file,orderMap:{上传返回id:序号}})`, `authAppName=yjsjbxxappnju`, `authBeanName=jbxxFileOpAuthManager`。
   响应校验：检查 `success=true` 和 `successCount=文件数`。

3. **回读附件信息 (必须在保存资料后)**：
   **严格顺序**：必须先调用资料保存接口（`saveStuExtendInfo.do`）并将生成的 `fileToken` 绑定到资料记录的 `FJ` 字段。保存资料后，再发起 `POST getUploadedAttachment/<fileToken>.do` 回读。如果在保存资料前调用回读，将无法返回 `items`。
   响应校验：检查 `success` 状态，并从 `items` 中获取已关联的文件名、大小和数量。

### 字段映射

- 字段映射：`title`/LWTM, `affiliation`/DYSMDW, `journal`/FBQK, `journalLevel`/KWJB, `published`/YL2(布尔), `publishedOn`/FBRQ, `acceptedOn`/YL3, `wordCount`/ZS(文本), `authorRole`/ZZWC, `impactFactor`/YXYZ(文本), `remarks`/BZ。
- 字段映射：`title`/JLMC, `awardedOn`/HJRQ, `organization`/JLBM, `amount`/JLJE(非负数值), `level`/JLJB, `ranking`/HJPMQK(文本), `description`/JLSM, `remarks`/BZ。
- 字段映射：`title`/ZLMC, `number`/ZLBH, `inventorRank`/BRPM(非负整数), `type`/ZLLX, `category`/ZLLB, `status`/WCQK, `date`/HDSJ。
- 可选字段：`projectLevel`/XMJB, `projectCategory`/XMLB, `projectNumber`/XMH, `projectTitle`/XMMC, `projectLeaderId`/XMFZRXGH, `projectLeader`/XMFZRXM, `funding`/XMJF(文本), `fundingSource`/JFLY, `studentRank`/XSPM(文本)。

著作：`title/ZZM`、`category/ZZLB`、`ranking/ZZPM`、`publisher/CBDW`、`publishedOn/CBSJ`。导师项目：`title/XMMC`、`participatedOn/CYSJ`、`hasPublication/FBJG`。

验证范围见[个人资料说明](profile.md#实网验证状态)。

## 研究生网上评教

[官方入口](https://ehall.nju.edu.cn/appShow?appId=5051510818951157)，应用根路径为 `https://ehallapp.nju.edu.cn/gsapp/sys/wspjapp`。读取入口页 `pageMeta.params.USERID` 确认登录态后，以下接口均以表单编码 `POST` 提交。

| 路径 | 参数与结果 |
| --- | --- |
| `modules/wspj/xskcpjwjcx.do` | `pageNumber/pageSize`；返回 `datas.xskcpjwjcx.rows`，`SFWCPJ=1` 表示已评教 |
| `modules/ckwdpjjl/xskcpjjgcx.do` | `pageNumber/pageSize`、可选 `querySetting`（按 `XNXQDM` 过滤）；返回历史评教记录与 `ZF/ZTDM` |
| `wspj/loadWjxx.do` | `WJWID/XNXQDM`；返回问卷 `wjList`、题目 `wjnrList`、定制选项 `wjnrxxList`、通用选项组 `wjxxzxxList` 与选课列表 `xkjgList` |
| `wspj/loadPjjgmxxx.do` | `BJDM/PCWID/WJWID/BPRID`；返回已暂存或已提交明细 `pjjgmxList` |
| `modules/wspj/pjjgxg.do` | `XNXQDM/BJDM/PCWID/WJWID/BPRID/BPRXM/KCDM/KCMC/BJMC/KKDW/ZTDM/ZF=0/PJJGMXJSON`；`ZTDM=0` 为暂存，`ZTDM=99` 为正式提交，`datas.pjjgxg.code=1` 成功 |

`list`、`history`、`show` 的读取与历史明细解析已实网验证；`save` 与 `submit` 写入依据官方前端 `pj.js` 契约实现并支持 `--dry-run` 预览，正式窗口写入待下次开放评教期实网验收。

## 研究生荣誉称号

[官方入口](https://ehall.nju.edu.cn/appShow?appId=6100758033855593)，应用根路径为 `https://ehallapp.nju.edu.cn/xxfw/sys/yjsrychappnju`。入口 `pageMeta.params.userId` 提供当前学号。

| 路径 | 参数与结果 |
| --- | --- |
| `modules/apply/xsdcxgrrychjxxx.do` | `XSBH/TJ1=3/TJ2=3/TJ3=3/FHTJ=""`；返回开放申报的个人荣誉称号列表 |
| `modules/apply/xsdcxysqrychxx.do` | `XSBH/XSBH1`；返回本人申请列表与 `SHZT/SHZT_DISPLAY` |
| `commoncall/callQuery/T_RYCH_ZL-DATAMODEL-QUERY.do` | `requestParams={RYCHDM}`；查询荣誉称号模板与动态表单模式 `DZ_SFQYSQBSZ` |
| `modules/apply/wysqjbxxbd.do` | `XSBH`；获取当前账号默认联系方式 |
| `modules/studentApply/checkSubmitApply.do` | `requestParamStr={RYCHDM,PDXN,PDXQ,JE,DWDM}`；申报资格前置校验 |
| `commoncall/callQuery/T_RYCH_GRPDXX-DATAMODEL-QUERY.do` | `requestParams={WID}`；读取申请详情、审核意见 `SHYJ` 与附件令牌 `FJ` |
| `modules/apply/gjrychcxxygshzt.do` | `RYCHDM`；返回 `DQZTDM -> XBZTDM` 审批流转链路 |
| `modules/studentApply/executeModeInfo.do` | `data={INDATA,MODE:"T_RYCH_GRPDXX",ACTIONTYPE,TYPE}`；`TYPE=0` 保存草稿，`TYPE=1` 正式提交 |
| `modules/studentApply/getHonorInfo.do` / `backHonorApply.do` | `requestParamStr={WID,RYCH_TYPE:"1"}`；检查撤回资格并撤回已提交申请 |
| `modules/studentApply/deleteHonorApply.do` | `requestParamStr={WID}`；删除本人 `SHZT=0` 草稿 |
| `../emapcomponent/file/uploadTempFile.do` / `saveAttachment` / `getUploadedAttachment` | 上传、绑定（动态表单带 `authAppName=rychapp,authBeanName=rychFileOpAuthManager`）及回读附件 |

开放称号列表、模板查询、申请详情、撤回资格探测及资格预检预览已通过实网验证。

## 研究生个人奖学金撤回与删除、个人资料更新、行程撤回

| 能力 | 官方接口 | 说明 |
| --- | --- | --- |
| 奖学金撤回与删除 | `modules/scholarShipApply/getScholarShipInfo.do`、`backScholarShipApply.do`、`deleteScholarShipApplyFunc.do` | 传 `requestParamStr={WID}`，需 `--yes` 确认并回读核对 |
| 个人资料修改 | `modules/infoStudent/saveStuExtendInfo.do` | 合并已有字段与更新字段并全量保留其余记录，提交前支持 `--dry-run` |
| 假期行程撤回 | `modules/holiday/backApply.do` | 传 `data={WID}`，撤回当前已登记假期行程并回读 `getStuIndexPage` 状态 |
