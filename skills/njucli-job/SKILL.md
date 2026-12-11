---
name: njucli-job
description: 查询南京大学就业指导中心门户的招聘岗位、招聘简章、校园宣讲会、双选会、通知公告与就业日历。涉及南大校招、实习、宣讲会、双选会或就业中心通知时使用。
---

# 就业信息

直接查询[南京大学就业门户](https://job.nju.edu.cn/)公开栏目，无需预先登录。

## 岗位与招聘简章

```bash
njucli job positions "软件" --size 10 --format json
njucli job positions --location 南京 --education 硕士 --full-time --format json
njucli job recruitments "研发" --format json
njucli job recruitment RECRUITMENT_ID --format json
```

`positions` 返回职位与所属招聘简章编号；`recruitment` 查看企业简介、网申地址与全部在招职位。

## 宣讲会、双选会与就业日历

```bash
njucli job talks "南京" --format json
njucli job talk TALK_ID --format json
njucli job fairs --format json
njucli job calendar --year 2026 --month 12 --format json
```

`talks` 查询专场宣讲会与校区场地；`fairs` 查询校园双选会；`calendar` 按年月列出全部就业日历安排。

## 就业通知

```bash
njucli job notices "选调" --format json
njucli job notice NOTICE_ID --format json
```

部分校内专属公告（如部分基层/选调详情）需校内权限，接口会按远端提示返回认证要求。接口字段见[接口说明](references/interfaces.md)。
