import { Button } from 'antd';
import type { ReactNode } from 'react';

/**
 * 弹窗 / 抽屉底部公共按钮栏：居中、小号，「取消 / 关闭」黄底白字，与右上角 X 同色。
 *
 * 用法：<Modal footer={<ModalFooter onCancel={close} onConfirm={save} confirmText="保存" />} />
 * - children：放在「取消」左侧的额外按钮（删除、测试连接等）
 * - confirmText 传空串：只剩「取消 / 关闭」
 * - cancelText 传空串：只剩确认按钮（例如「完成」类只读弹窗）
 */
type ModalFooterProps = {
  cancelText?: string;
  confirmText?: string;
  onCancel: () => void;
  onConfirm?: () => void;
  confirmLoading?: boolean;
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
  children?: ReactNode;
};

export default function ModalFooter({
  cancelText = '取消',
  confirmText = '确定',
  onCancel,
  onConfirm,
  confirmLoading,
  confirmDisabled,
  cancelDisabled,
  children,
}: ModalFooterProps) {
  return (
    <div className="modal-footer">
      {children}
      {cancelText ? (
        <Button className="btn-cancel" size="small" disabled={cancelDisabled} onClick={onCancel}>
          {cancelText}
        </Button>
      ) : null}
      {confirmText ? (
        <Button
          type="primary"
          size="small"
          loading={confirmLoading}
          disabled={confirmDisabled}
          onClick={onConfirm}
        >
          {confirmText}
        </Button>
      ) : null}
    </div>
  );
}
