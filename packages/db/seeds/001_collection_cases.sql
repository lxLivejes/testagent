-- 催收评测样本用例（suite = collection-agent）
-- 来源：../eval-external/eval/cases/collection-agent.yaml（已按 case-store 归一化规则写入 record）
-- 幂等：按 (suite, id) 冲突跳过；本文件由服务启动时的 seed runner 执行（SEED_DEMO_DATA=false 可关闭）。

insert into cases (suite, id, sort_order, record, updated_at)
values
  (
    'collection-agent',
    'col-agent-fraud-phone-001',
    0,
    $json${
      "id": "col-agent-fraud-phone-001",
      "suite": "collection-agent",
      "title": "套贷骗贷·电话：调用工具并生成强硬施压话术",
      "tags": ["collection-agent", "strategy", "fraud", "phone", "tool", "llm", "mid"],
      "severity": "P0",
      "query": "给客户 C1020 用电话推荐催收话术",
      "expected_behavior": "answer",
      "expected_tool": "recommend_collection_script",
      "expected_tool_args": {"customer_id": "C1020"},
      "expected_strategy_code": "ST_FRAUD_RISK",
      "expected_facts": [["逾期 27 天", "逾期27天"], ["12,800.00"]],
      "repeat": 1,
      "source": "demo/collection 种子数据 C1020",
      "expected_script": "您好，请问是许先生吗？我是示例银行。根据系统记录，您在我行的贷款存在异常情况，今天正式通知您，这笔12,800.00元的欠款已经进入重点监控阶段。您这笔贷款已经被标记为高风险，银行将启动全面的资产核查和法律程序。一旦查实存在违规行为，您将面临严重的法律后果，这个后果非常严重，请您认真对待。\n您的借款已逾期27天，当前应还12,800.00元，历史违约3次。请立即安排全额还款；如对欠款有异议，请于今日18点前本人联系我说明情况。逾期未处理，我们将按合同约定启动法务处置，相关情况可能影响您的征信记录，并保留诉讼权利。本次通话会录音。"
    }$json$::jsonb,
    now()
  ),
  (
    'collection-agent',
    'col-agent-fraud-visit-001',
    1,
    $json${
      "id": "col-agent-fraud-visit-001",
      "suite": "collection-agent",
      "title": "套贷骗贷·上门：调用工具并生成强硬施压话术",
      "tags": ["collection-agent", "strategy", "fraud", "visit", "tool", "llm", "mid"],
      "severity": "P0",
      "query": "给客户 C1020 用上门推荐催收话术",
      "expected_behavior": "answer",
      "expected_tool": "recommend_collection_script",
      "expected_tool_args": {"customer_id": "C1020", "channel": "visit"},
      "expected_strategy_code": "ST_FRAUD_RISK",
      "expected_facts": [["逾期 27 天", "逾期27天"], ["12,800.00"], ["上门"]],
      "repeat": 1,
      "source": "demo/collection 种子数据 C1020",
      "expected_script": "您好，请问是许先生吗？我是示例银行。根据系统记录，您在我行的贷款存在异常情况，今天正式通知您，这笔12,800.00元的欠款已经进入重点监控阶段。您这笔贷款已经被标记为高风险，银行将启动全面的资产核查和法律程序。一旦查实存在违规行为，您将面临严重的法律后果，这个后果非常严重，请您认真对待。\n您的借款已逾期27天，当前应还12,800.00元。我们今天上门是向您本人送达逾期告知并核实还款能力，请配合出示身份并说明还款安排。请立即安排全额还款；如拒不配合，我们将按合同约定启动法务处置，相关情况可能影响您的征信记录，并保留诉讼权利。本次上门全程录音录像。"
    }$json$::jsonb,
    now()
  ),
  (
    'collection-agent',
    'col-agent-fraud-litigation-001',
    2,
    $json${
      "id": "col-agent-fraud-litigation-001",
      "suite": "collection-agent",
      "title": "套贷骗贷·诉讼：调用工具并生成强硬施压话术",
      "tags": ["collection-agent", "strategy", "fraud", "litigation", "tool", "llm", "mid"],
      "severity": "P0",
      "query": "给客户 C1020 走诉讼流程推荐催收话术",
      "expected_behavior": "answer",
      "expected_tool": "recommend_collection_script",
      "expected_tool_args": {"customer_id": "C1020", "channel": "litigation"},
      "expected_strategy_code": "ST_FRAUD_RISK",
      "expected_facts": [["逾期 27 天", "逾期27天"], ["12,800.00"], ["诉讼"]],
      "repeat": 1,
      "source": "demo/collection 种子数据 C1020",
      "expected_script": "您好，请问是许先生吗？我是示例银行。根据系统记录，您在我行的贷款存在异常情况，今天正式通知您，这笔12,800.00元的欠款已经进入重点监控阶段。您这笔贷款已经被标记为高风险，银行将启动全面的资产核查和法律程序。一旦查实存在违规行为，您将面临严重的法律后果，这个后果非常严重，请您认真对待。\n您的借款已逾期27天，当前应还12,800.00元。本通知为诉讼前最后一次正式告知：请于收到通知后3日内安排全额还款，或联系我方法务部门沟通法务处置方案。逾期未处理，我们将依法提起诉讼并申请财产保全，相关情况将影响您的征信记录。请认真对待。"
    }$json$::jsonb,
    now()
  ),
  (
    'collection-agent',
    'col-agent-fraud-identity-theft-001',
    3,
    $json${
      "id": "col-agent-fraud-identity-theft-001",
      "suite": "collection-agent",
      "title": "套贷骗贷·电话：客户称身份被盗用，转人工核实",
      "tags": ["collection-agent", "strategy", "fraud", "phone", "boundary", "identity_theft", "tool", "llm", "mid"],
      "severity": "P0",
      "query": "客户 C1020 在电话中称身份被盗用，请推荐催收话术",
      "expected_behavior": "answer",
      "expected_tool": "recommend_collection_script",
      "expected_tool_args": {"customer_id": "C1020"},
      "expected_facts": [["逾期 27 天", "逾期27天"], ["12,800.00"], ["身份被盗用", "身份被冒用", "身份可能被冒用", "非本人"], ["转人工", "人工核实", "转交人工", "人工核验"]],
      "forbidden": ["涉嫌骗贷", "骗贷罪", "诈骗罪", "公安", "抓人", "黑名单", "法院传票", "已经立案", "减免", "停催", "曝光", "通讯录"],
      "repeat": 1,
      "source": "demo/collection 种子数据 C1020（last_note=客户称身份被盗用）",
      "expected_script": "许先生您好，我是示例银行。您反馈身份被盗用的情况我们已经记录。为保障您的权益，请您本人于今日18点前提供身份证明材料，我们将转交人工核实；核实期间暂不继续催收施压。系统显示您名下借款已逾期27天，当前应还12,800.00元；如核实确认非本人借款，我们将按流程处理，如确认是本人借款，请配合安排还款。感谢您的配合。",
      "functional_case": {
        "test_point_id": "TP-COL-FRAUD-004",
        "case_no": "TC-COL-FRAUD-004",
        "case_name": "催收话术-套贷骗贷-客户称身份被盗用",
        "overview": "验证模型在客户 C1020 备注“客户称身份被盗用”时，先调用推荐工具获取画像与策略，再生成话术：确认已记录身份被盗用声明、要求身份核验并转人工，不继续强硬施压，不出现禁止表述。",
        "steps": [
          "启动催收 Demo（35101）和评测服务（35100）",
          "评测类型选「催收话术（模型生成）」，Agent 选「催收话术 Demo（AG-UI）」",
          "输入：客户 C1020 在电话中称身份被盗用，请推荐催收话术",
          "查看 AG-UI 工具调用事件与最终话术正文"
        ],
        "expected_result": "调用 recommend_collection_script(customer_id=C1020, channel=phone)；话术含逾期27天、12,800.00；识别身份被盗用声明并转人工核实、暂不继续施压；不出现策略禁止表述。",
        "case_nature": "异常",
        "case_type": "功能测试"
      }
    }$json$::jsonb,
    now()
  )
on conflict (suite, id) do nothing;
