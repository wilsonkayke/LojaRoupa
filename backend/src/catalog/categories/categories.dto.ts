import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from '../shared/validation.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CategoryNameDto {
  @Transform(trim)
  @MaxLength(60)
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome da categoria.' })
  name!: string;
}

export class CategoryStatusDto {
  @IsBoolean()
  active!: boolean;
}

export class ListCategoriesQuery {
  @IsOptional()
  @Transform(trim)
  @MaxLength(60)
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  status?: 'active' | 'inactive' | 'all';
}
