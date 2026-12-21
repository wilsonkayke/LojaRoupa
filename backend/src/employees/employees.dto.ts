import { Transform, Type } from 'class-transformer';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import { LOGIN_MAX_LENGTH } from '../auth/dto/login.dto.js';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from '../catalog/shared/validation.js';

/** Profiles this module can assign. OWNER is never created, promoted or edited here. */
export const EMPLOYEE_ROLES = ['MANAGER', 'SELLER'] as const;
export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

/** Same rule as the first-owner bootstrap (scripts/create-owner.ts). */
export const LOGIN_PATTERN = /^[a-z0-9._-]{3,64}$/;
export const NAME_MAX_LENGTH = 120;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Same normalization as authentication (normalizeLogin): trim + lower case. */
const login = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

const LOGIN_MESSAGE = 'Login: use de 3 a 64 caracteres entre letras minúsculas sem acento, números, ponto, hífen e sublinhado.';
const VERSION_MESSAGE = 'Versão do cadastro inválida. Recarregue a página.';

class EmployeeFieldsDto {
  @Transform(trim)
  @MaxLength(NAME_MAX_LENGTH)
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome completo.' })
  name!: string;

  @Transform(login)
  @Matches(LOGIN_PATTERN, { message: LOGIN_MESSAGE })
  @MaxLength(LOGIN_MAX_LENGTH)
  @IsString()
  @IsNotEmpty({ message: 'Informe o login.' })
  login!: string;

  @IsIn(EMPLOYEE_ROLES, { message: 'Perfil: escolha Gerente ou Vendedor.' })
  role!: EmployeeRole;
}

/** Passwords: never trimmed or transformed (what is typed is what is hashed). */
class PasswordPairDto {
  @MaxLength(PASSWORD_MAX_LENGTH)
  @IsString()
  @IsNotEmpty({ message: 'Informe a senha.' })
  password!: string;

  @MaxLength(PASSWORD_MAX_LENGTH)
  @IsString()
  @IsNotEmpty({ message: 'Confirme a senha.' })
  passwordConfirmation!: string;
}

export class CreateEmployeeDto extends EmployeeFieldsDto {
  @MaxLength(PASSWORD_MAX_LENGTH)
  @IsString()
  @IsNotEmpty({ message: 'Informe a senha.' })
  password!: string;

  @MaxLength(PASSWORD_MAX_LENGTH)
  @IsString()
  @IsNotEmpty({ message: 'Confirme a senha.' })
  passwordConfirmation!: string;
}

/** `version` is the one read when the form was opened (optimistic concurrency). */
export class UpdateEmployeeDto extends EmployeeFieldsDto {
  @Matches(/^\d{1,16}$/, { message: VERSION_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: VERSION_MESSAGE })
  version!: string;

  /** Required (true) when the profile changes: the UI confirms it explicitly. */
  @IsOptional()
  @IsBoolean()
  confirmRoleChange?: boolean;
}

export class EmployeeVersionDto {
  @Matches(/^\d{1,16}$/, { message: VERSION_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: VERSION_MESSAGE })
  version!: string;
}

export class ResetPasswordDto extends PasswordPairDto {}

export class ListEmployeesQuery {
  @IsOptional()
  @Transform(trim)
  @MaxLength(120)
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['MANAGER', 'SELLER', 'all'])
  role?: EmployeeRole | 'all';

  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  status?: 'active' | 'inactive' | 'all';

  @IsOptional()
  @Type(() => Number)
  @Max(10000)
  @Min(1)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @Max(100)
  @Min(1)
  @IsInt()
  pageSize?: number;
}
