import { Col, Form, Row } from '@douyinfe/semi-ui';
import { FormPasswordInput } from '@/components/PasswordInput';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import { SensitiveFormInput } from '@/components/sensitive/SensitiveFormInput';
import type { Role, User } from '@zenith/shared/identity';
import type { PasswordRules as PasswordPolicy } from '@zenith/shared/settings';
import type { TreeNodeData } from '@douyinfe/semi-ui/lib/es/tree';
import { protectedSuperRoleId } from './user-helpers';

interface UserFormFieldsProps {
  editingUser: User | null;
  canEditProfile: boolean;
  canEditOrganization: boolean;
  canAssignRoles: boolean;
  sensitiveFields: Parameters<typeof SensitiveFormInput>[0]['control'];
  createPwdVal: string;
  passwordPolicy: PasswordPolicy | null;
  onCreatePwdChange: (v: string) => void;
  departmentTreeData: TreeNodeData[];
  positionOptionList: Array<{ value: number; label: string }>;
  allRoles: Role[];
  genderOptions: Array<{ value: string; label: string }>;
}

/** 用户新增/编辑表单字段区（原 UsersPage 内嵌 EditFormModal 子树）。 */
export function UserFormFields({
  editingUser,
  canEditProfile,
  canEditOrganization,
  canAssignRoles,
  sensitiveFields,
  createPwdVal,
  passwordPolicy,
  onCreatePwdChange,
  departmentTreeData,
  positionOptionList,
  allRoles,
  genderOptions,
}: Readonly<UserFormFieldsProps>) {
  return (
    <>
      {editingUser ? (
        <>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Input field="username" label="用户名" disabled />
            </Col>
            <Col span={12}>
              <Form.Input
                field="nickname"
                label="昵称"
                placeholder="请输入昵称"
                disabled={!canEditProfile}
                rules={[{ required: true, message: '请输入昵称' }]}
              />
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <SensitiveFormInput
                control={sensitiveFields}
                field="phone"
                label="手机号码"
                disabled={!canEditProfile}
                placeholder="请输入手机号码"
                rules={[{ pattern: /^1[3-9]\d{9}$/, message: '请输入正确的手机号码' }]}
              />
            </Col>
          </Row>
        </>
      ) : (
        <>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Input
                field="username"
                label="用户名"
                placeholder="请输入用户名"
                rules={[{ required: true, message: '请输入用户名' }]}
              />
            </Col>
            <Col span={12}>
              <Form.Input
                field="nickname"
                label="昵称"
                placeholder="请输入昵称"
                rules={[{ required: true, message: '请输入昵称' }]}
              />
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <FormPasswordInput
                field="password"
                label="密码"
                placeholder="请输入密码"
                rules={[{ required: true, message: '请输入密码' }]}
                onChange={(v) => onCreatePwdChange(String(v ?? ''))}
                helpText={<PasswordStrengthMeter password={createPwdVal} policy={passwordPolicy} />}
              />
            </Col>
            <Col span={12}>
              <Form.Input
                field="phone"
                label="手机号码"
                placeholder="请输入手机号码"
                rules={[{ pattern: /^1[3-9]\d{9}$/, message: '请输入正确的手机号码' }]}
              />
            </Col>
          </Row>
        </>
      )}
      <Row gutter={16}>
        <Col span={12}>
          <SensitiveFormInput
            control={sensitiveFields}
            field="email"
            label="邮箱"
            disabled={Boolean(editingUser) && !canEditProfile}
            placeholder="请输入邮箱"
            rules={[{ type: 'email', message: '邮箱格式不正确' }]}
          />
        </Col>
        {canEditOrganization && (
          <Col span={12}>
            <Form.TreeSelect
              field="departmentId"
              label="所属部门"
              style={{ width: '100%' }}
              treeData={departmentTreeData}
              placeholder="请选择所属部门"
              filterTreeNode
              showClear
            />
          </Col>
        )}
      </Row>
      {(canEditOrganization || canAssignRoles) && (
        <Row gutter={16}>
          {canEditOrganization && (
            <Col span={12}>
              <Form.Select
                field="positionIds"
                label="岗位"
                style={{ width: '100%' }}
                multiple
                filter
                showClear
                optionList={positionOptionList}
                placeholder="请选择岗位"
                maxTagCount={2}
                showRestTagsPopover
              />
            </Col>
          )}
          {canAssignRoles && (
            <Col span={12}>
              <Form.Select
                field="roleIds"
                label="角色"
                style={{ width: '100%' }}
                multiple
                filter
                showClear={protectedSuperRoleId(editingUser) === undefined}
                optionList={allRoles.map((role) => ({
                  value: role.id,
                  label: role.name,
                  disabled: role.id === protectedSuperRoleId(editingUser),
                }))}
                placeholder="请选择角色"
                maxTagCount={2}
                showRestTagsPopover
              />
            </Col>
          )}
        </Row>
      )}
      <Row gutter={16}>
        <Col span={12}>
          <Form.Select
            field="gender"
            label="性别"
            disabled={Boolean(editingUser) && !canEditProfile}
            style={{ width: '100%' }}
            showClear
            optionList={genderOptions}
            placeholder="请选择性别"
          />
        </Col>
        <Col span={12}>
          <Form.DatePicker
            field="birthDate"
            label="出生日期"
            disabled={Boolean(editingUser) && !canEditProfile}
            type="date"
            style={{ width: '100%' }}
            placeholder="请选择出生日期"
            showClear
          />
        </Col>
      </Row>
    </>
  );
}
