import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { Button, Input, Modal, Tooltip } from 'antd';
import ModalFooter from './ModalFooter';

/**
 * 带放大编辑入口的文本域。
 *
 * 表单里长话术直接展示会挤占弹窗高度，缩成几行又不便校对；
 * 这里保持原有行数，右上角提供放大入口，弹窗与内联文本域共用同一个受控值，
 * 关闭弹窗不会丢失编辑内容。
 */

export interface ExpandableTextAreaProps {
  value?: string;
  onChange?: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  rows?: number;
  placeholder?: string;
  /** 放大弹窗标题 */
  title?: string;
}

function ExpandIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 2H2v4M10 2h4v4M6 14H2v-4M10 14h4v-4" />
    </svg>
  );
}

export default function ExpandableTextArea({
  value,
  onChange,
  rows = 4,
  placeholder,
  title = '放大编辑',
}: ExpandableTextAreaProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="expandable-textarea">
      <Input.TextArea
        value={value}
        onChange={onChange}
        rows={rows}
        placeholder={placeholder}
        style={{ paddingRight: 40 }}
      />
      <Tooltip title="放大编辑">
        <Button
          type="text"
          size="small"
          className="expandable-textarea__trigger"
          aria-label="放大编辑"
          onClick={() => setOpen(true)}
        >
          <ExpandIcon />
        </Button>
      </Tooltip>
      <Modal
        title={title}
        open={open}
        width={900}
        destroyOnHidden
        onCancel={() => setOpen(false)}
        footer={<ModalFooter cancelText="关闭" confirmText="" onCancel={() => setOpen(false)} />}
      >
        <Input.TextArea
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          spellCheck={false}
          style={{ height: '58vh', resize: 'none' }}
        />
      </Modal>
    </div>
  );
}
